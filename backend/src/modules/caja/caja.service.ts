import {
  Injectable,
  BadRequestException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { PedidosGateway } from '../pedidos/pedidos.gateway';
import { RegistrarPagoDto } from './dto/registrar-pago.dto';
import {
  EstadoMesa,
  EstadoPedido,
  EstadoCaja,
  MetodoPago,
  Prisma,
} from '@prisma/client';
import { CartaGateway } from '../carta/carta.gateway';
import { PedidosService } from '../pedidos/pedidos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { SipQrService } from './sip-qr.service';

@Injectable()
export class CajaService {
  private readonly logger = new Logger(CajaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly gateway: PedidosGateway,
    private readonly cartaGateway: CartaGateway,
    private readonly pedidosService: PedidosService,
    private readonly auditoriaService: AuditoriaService,
    private readonly sipQrService: SipQrService,
  ) {}

  /**
   * Registra el pago de un pedido en una transacción atómica Prisma.
   * 1. Valida pedido cobrable
   * 2. Obtiene o crea caja del turno
   * 3. Crea Transaccion
   * 4. Actualiza acumuladores de caja
   * 5. Cambia pedido a ENTREGADO
   * 6. Libera mesa a LIBRE
   * 7. Emite WebSocket events
   */
  async registrarPago(cajeroId: string, dto: RegistrarPagoDto, rol?: string) {
    const { pedidoId, metodoPago, montoRecibido, nit, razonSocial } = dto;

    const result = await this.prisma.$transaction(async (tx) => {
      // Evita registrar dos cobros simultáneos para el mismo pedido.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pedidoId}))`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'caja-operaciones'}))`;
      // ── 1. Buscar y validar pedido ──
      const pedido = await tx.pedido.findUnique({
        where: { id: pedidoId },
        include: {
          detalles: {
            include: { plato: { select: { nombre: true } } },
          },
          mesa: true,
          mesero: { select: { id: true, nombre: true } },
        },
      });

      if (!pedido) {
        throw new NotFoundException(`Pedido con ID ${pedidoId} no encontrado`);
      }

      const cobroExistente = await tx.transaccion.findFirst({ where: { pedidoId } });
      if (cobroExistente) {
        throw new BadRequestException('Este pedido ya tiene un pago registrado.');
      }
      if (metodoPago === 'EFECTIVO' && montoRecibido < Number(pedido.total)) {
        throw new BadRequestException('El monto recibido es insuficiente.');
      }
      if (metodoPago !== 'QR') {
        const qrExistente = await tx.$queryRaw<Array<{ alias: string }>>`SELECT alias FROM qr_pagos WHERE pedido_id = ${pedidoId}::uuid`;
        if (qrExistente.length) {
          await tx.auditoriaEvento.create({ data: {
            tipoEvento: 'CAMBIO_METODO_CON_QR', mesaId: pedido.mesaId, mesaNumero: pedido.mesa.numero,
            usuarioId: cajeroId, rolUsuario: rol || null,
            descripcion: 'Se registró el cobro por otro método con un QR anterior asociado.',
            metadata: { pedidoId, alias: qrExistente[0].alias, metodoPago, montoRecibido, estadoQr: 'NO_CONSULTADO' },
          } });
        }
      }
      if (metodoPago === 'QR') {
        if (!dto.aliasQr) throw new BadRequestException('Falta el identificador del QR.');
        await this.sipQrService.verificarPagoMesa(pedido.id, pedido.mesa.numero, Number(pedido.total), dto.aliasQr);
      }

      const estadosCobrable: EstadoPedido[] = [
        EstadoPedido.ABIERTO,
        EstadoPedido.EN_COCINA,
        EstadoPedido.LISTO,
        EstadoPedido.ENTREGADO,
      ];
      if (!estadosCobrable.includes(pedido.estado)) {
        throw new BadRequestException(
          `El pedido no está en estado cobrable (estado actual: ${pedido.estado})`,
        );
      }

      // Los cobros se registran en el turno abierto, también si los procesa un administrador.
      const caja = await tx.caja.findFirst({
        where: { estado: EstadoCaja.ABIERTA },
        orderBy: { apertura: 'desc' },
      });

      if (!caja) {
        throw new BadRequestException('Abre un turno de caja antes de registrar el cobro.');
      }

      // ── 3. Calcular montos ──
      const subtotal = Number(pedido.total);
      const totalFinal = subtotal;
      const cambio =
        metodoPago === 'EFECTIVO'
          ? Number(new Prisma.Decimal(montoRecibido).minus(pedido.total).toDecimalPlaces(2))
          : 0;

      // ── 4. Crear registro de Transaccion ──
      const transaccion = await tx.transaccion.create({
        data: {
          monto: new Prisma.Decimal(totalFinal),
          metodoPago: metodoPago as MetodoPago,
          cambio: new Prisma.Decimal(cambio),
          nit: nit || null,
          razonSocial: razonSocial || null,
          cajaId: caja.id,
          pedidoId: pedido.id,
        },
      });

      // ── 5. Actualizar acumuladores de la Caja ──
      const incremento = new Prisma.Decimal(totalFinal);
      const cajaUpdate: any = {
        totalVentas: { increment: incremento },
      };
      if (metodoPago === 'EFECTIVO')
        cajaUpdate.totalEfectivo = { increment: incremento };
      if (metodoPago === 'TARJETA')
        cajaUpdate.totalTarjeta = { increment: incremento };
      if (metodoPago === 'QR')
        cajaUpdate.totalQr = { increment: incremento };

      await tx.caja.update({
        where: { id: caja.id },
        data: cajaUpdate,
      });

      // ── 6. Actualizar pedido a ENTREGADO si no lo está ──
      if (pedido.estado !== EstadoPedido.ENTREGADO) {
        await tx.pedido.update({
          where: { id: pedido.id },
          data: { estado: EstadoPedido.ENTREGADO },
        });
      }

      // ── 7. Liberar mesa ──
      await tx.mesa.update({
        where: { id: pedido.mesaId },
        data: { estado: EstadoMesa.LIBRE },
      });

      // ── 8. Generar número de recibo ──
      const nroRecibo = `TKY-${transaccion.id.toUpperCase()}`;

      // ── 9. Obtener nombre del cajero ──
      const cajero = await tx.usuario.findUnique({
        where: { id: cajeroId },
        select: { nombre: true },
      });

      return {
        transaccionId: transaccion.id,
        nroRecibo,
        fecha: transaccion.createdAt,
        mesa: { numero: pedido.mesa.numero, id: pedido.mesa.id },
        mesero: { nombre: pedido.mesero.nombre },
        cajero: { nombre: cajero?.nombre || 'Operador' },
        canalOrigen: (pedido as any).canalOrigen || 'MESERO_POS',
        items: pedido.detalles.filter(d => d.estadoItem !== 'CANCELADO').map((d) => ({
          nombre: d.varianteNombreSnapshot ? `${d.plato.nombre} (${d.varianteNombreSnapshot})` : d.plato.nombre,
          cantidad: d.cantidad,
          precioUnitario: Number(d.precioUnitario),
          subtotal: Number(d.precioUnitario) * d.cantidad,
          notas: d.notas,
        })),
        subtotal,
        descuento: 0,
        total: totalFinal,
        metodoPago,
        montoRecibido:
          metodoPago === 'EFECTIVO' ? montoRecibido : totalFinal,
        cambio,
        nit: transaccion.nit,
        razonSocial: transaccion.razonSocial,
      };
    }, { timeout: 30000 });

    // Liberar el QR activo de la mesa para que el próximo comensal genere uno nuevo
    this.sipQrService.limpiarQrMesa(result.mesa.numero);

    // ── Registrar en Auditoría Inmutable ──
    await this.auditoriaService.registrarEvento({
      tipoEvento: 'COBRO_CAJA',
      mesaId: result.mesa.id,
      mesaNumero: result.mesa.numero,
      usuarioId: cajeroId,
      usuarioNombre: result.cajero.nombre,
      rolUsuario: 'CAJERO',
      meseroResponsableNombre: result.mesero.nombre,
      canalOrigen: result.canalOrigen as any,
      descripcion: `Cobro finalizado en Caja para Mesa ${result.mesa.numero} — Recibo ${result.nroRecibo} por Bs. ${result.total} (${result.metodoPago}). Mesero responsable: ${result.mesero.nombre}`,
      metadata: {
        transaccionId: result.transaccionId,
        nroRecibo: result.nroRecibo,
        total: result.total,
        metodoPago: result.metodoPago,
        montoRecibido: result.montoRecibido,
        cambio: result.cambio,
        canalOrigen: result.canalOrigen,
        cajero: result.cajero.nombre,
        mesero: result.mesero.nombre,
      },
    });

    // ── Emitir eventos WebSocket (fuera de la transacción) ──
    this.gateway.broadcastMesaEstado(result.mesa.id, EstadoMesa.LIBRE);
    this.gateway.broadcastEstadoPedido(pedidoId, EstadoPedido.ENTREGADO);
    this.gateway.broadcastTransaccionCreada(result);
    this.gateway.broadcastPagoConfirmado(result.mesa.numero, result);
    this.cartaGateway.broadcastPagoConfirmadoPublico(result.mesa.numero, result);
    this.cartaGateway.broadcastEstadoPedidoPublico(pedidoId, result.mesa.numero, 'PAGADO');
    this.pedidosService.removerLlamadaMesero(result.mesa.numero, result.mesero.nombre);

    this.logger.log(
      `✅ Pago registrado: ${result.nroRecibo} | Mesa ${result.mesa.numero} | Bs. ${result.total} | ${result.metodoPago} | Mesero: ${result.mesero.nombre}`,
    );

    return result;
  }

  /**
   * Consulta la caja abierta del usuario actual
   */
  async obtenerCajaAbierta(usuarioId: string) {
    return this.prisma.caja.findFirst({
      where: { usuarioId, estado: EstadoCaja.ABIERTA },
      include: {
        usuario: { select: { nombre: true, rol: true } },
        _count: { select: { transacciones: true } },
      },
    });
  }

  /**
   * Obtiene el listado inmutable de transacciones del día de hoy.
   * Filtra las transacciones creadas en las últimas 24 horas o asociadas a la caja activa.
   */
  async reporteVentas(desde: string, hasta: string) {
    const formato = /^\d{4}-\d{2}-\d{2}$/;
    if (!formato.test(desde || '') || !formato.test(hasta || '')) throw new BadRequestException('Selecciona fechas válidas.');
    const inicio = new Date(`${desde}T00:00:00-04:00`);
    const fin = new Date(`${hasta}T00:00:00-04:00`);
    const dia = 86400000;
    if (!Number.isFinite(inicio.getTime()) || !Number.isFinite(fin.getTime()) || inicio > fin || fin.getTime() - inicio.getTime() > 92 * dia || inicio.toISOString().slice(0, 10) !== desde || fin.toISOString().slice(0, 10) !== hasta) {
      throw new BadRequestException('Selecciona un rango válido de hasta 93 días.');
    }
    const transacciones = await this.prisma.transaccion.findMany({
      where: { createdAt: { gte: inicio, lt: new Date(fin.getTime() + dia) } },
      select: { createdAt: true, pedidoId: true, monto: true, metodoPago: true, pedido: { select: { createdAt: true, detalles: { where: { estadoItem: { not: 'CANCELADO' } }, select: { cantidad: true, plato: { select: { id: true, nombre: true } } } } } } },
      orderBy: { createdAt: 'asc' },
    });
    const agrupados = new Map<string, { metodo: string; total: Prisma.Decimal; cantidad: number }>();
    const pedidos = new Set<string>();
    const productos = new Map<string, { nombre: string; cantidad: number }>();
    let minutos = 0;
    let tiemposValidos = 0;
    for (const transaccion of transacciones) {
      const grupo = agrupados.get(transaccion.metodoPago) || { metodo: transaccion.metodoPago, total: new Prisma.Decimal(0), cantidad: 0 };
      grupo.total = grupo.total.plus(transaccion.monto);
      grupo.cantidad++;
      agrupados.set(transaccion.metodoPago, grupo);
      if (pedidos.has(transaccion.pedidoId)) continue;
      pedidos.add(transaccion.pedidoId);
      const duracion = transaccion.createdAt.getTime() - transaccion.pedido.createdAt.getTime();
      if (duracion >= 0) { minutos += duracion / 60000; tiemposValidos++; }
      for (const detalle of transaccion.pedido.detalles) {
        const actual = productos.get(detalle.plato.id) || { nombre: detalle.plato.nombre, cantidad: 0 };
        actual.cantidad += detalle.cantidad;
        productos.set(detalle.plato.id, actual);
      }
    }
    const metodos = [...agrupados.values()].map(g => ({ metodo: g.metodo, total: Number(g.total), cantidad: g.cantidad }));
    const masPedidos = [...productos.values()].sort((a, b) => b.cantidad - a.cantidad || a.nombre.localeCompare(b.nombre)).slice(0, 10);
    const itemsListos = await this.prisma.detallePedido.findMany({
      where: { listoAt: { gte: inicio, lt: new Date(fin.getTime() + dia) }, estadoItem: { not: 'CANCELADO' } },
      select: { createdAt: true, listoAt: true },
    });
    const tiemposListos = itemsListos.flatMap(item => {
      if (!item.listoAt) return [];
      const tiempo = (item.listoAt.getTime() - item.createdAt.getTime()) / 60000;
      return tiempo >= 0 ? [tiempo] : [];
    });
    return { desde, hasta, zonaHoraria: 'America/La_Paz', metodos, total: Number([...agrupados.values()].reduce((s, m) => s.plus(m.total), new Prisma.Decimal(0))), cantidad: transacciones.length, pedidosCobrados: pedidos.size, tiempoPromedioHastaCobroMin: tiemposValidos ? Math.round(minutos / tiemposValidos) : null, tiemposValidos, masPedidos, tiempoPromedioHastaListoMin: tiemposListos.length ? Math.round(tiemposListos.reduce((a, b) => a + b, 0) / tiemposListos.length) : null, itemsConTiempo: tiemposListos.length };
  }

  async obtenerTransaccionesHoy() {
    const hoy = new Date();
    const veinticuatroHorasAtras = new Date(hoy.getTime() - 24 * 60 * 60 * 1000);

    const transacciones = await this.prisma.transaccion.findMany({
      where: {
        OR: [
          {
            createdAt: {
              gte: veinticuatroHorasAtras,
            },
          },
          {
            caja: {
              estado: EstadoCaja.ABIERTA,
            },
          },
        ],
      },

      include: {
        caja: {
          include: {
            usuario: {
              select: { nombre: true },
            },
          },
        },
        pedido: {
          include: {
            mesa: {
              select: { numero: true },
            },
            mesero: {
              select: { nombre: true },
            },
            detalles: {
              include: {
                plato: {
                  select: { nombre: true },
                },
              },
            },
          },
        },
      },
      orderBy: {
        createdAt: 'asc',
      },
    });

    const formatted = transacciones.map((t) => {
      const subtotal = Number(t.pedido.subtotal);
      const total = Number(t.monto);
      const cambio = Number(t.cambio);
      const nroRecibo = `TKY-${t.id.toUpperCase()}`;

      return {
        transaccionId: t.id,
        nroRecibo,
        fecha: t.createdAt.toISOString(),
        mesa: { numero: t.pedido.mesa.numero },
        mesero: { nombre: t.pedido.mesero.nombre },
        cajero: { nombre: t.caja.usuario.nombre },
        cajeroEsResponsableTurno: true,
        canalOrigen: t.pedido.canalOrigen,
        items: t.pedido.detalles.filter(d => d.estadoItem !== 'CANCELADO').map((d) => ({
          nombre: d.varianteNombreSnapshot ? `${d.plato.nombre} (${d.varianteNombreSnapshot})` : d.plato.nombre,
          cantidad: d.cantidad,
          precioUnitario: Number(d.precioUnitario),
          subtotal: Number(d.precioUnitario) * d.cantidad,
          notas: d.notas,
        })),
        subtotal,
        descuento: 0,
        total,
        metodoPago: t.metodoPago,
        montoRecibido: t.metodoPago === 'EFECTIVO' ? total + cambio : total,
        cambio,
        nit: t.nit,
        razonSocial: t.razonSocial,
      };
    });

    // Invertir para mostrar primero las más recientes en el feed
    return formatted.reverse();
  }

  /**
   * Abre un nuevo turno de caja declarando el fondo inicial de sencillo.
   */
  async abrirCaja(usuarioId: string, montoApertura: number) {
    if (!Number.isFinite(montoApertura) || montoApertura < 0 || montoApertura > 99999999.99 || new Prisma.Decimal(montoApertura).decimalPlaces() > 2) throw new BadRequestException('El fondo inicial debe ser un monto válido, no negativo y con hasta dos decimales.');
    return this.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'caja-operaciones'}))`;
    const cajaExistente = await tx.caja.findFirst({
      where: { estado: EstadoCaja.ABIERTA },
    });
    if (cajaExistente) {
      throw new BadRequestException('Ya existe un turno de caja abierto en el sistema.');
    }

    const usuario = await tx.usuario.findUnique({ where: { id: usuarioId } });
    if (!usuario) throw new NotFoundException('Usuario no encontrado');

    const nuevaCaja = await tx.caja.create({
      data: {
        usuarioId,
        montoApertura: new Prisma.Decimal(montoApertura),
        estado: EstadoCaja.ABIERTA,
      },
      include: {
        usuario: { select: { nombre: true, rol: true } },
      },
    });

    await tx.auditoriaEvento.create({ data: {
      tipoEvento: 'APERTURA_CAJA',
      usuarioId,
      usuarioNombre: usuario.nombre,
      rolUsuario: usuario.rol,
      descripcion: `Turno de caja abierto por ${usuario.nombre} con fondo de sencillo de Bs. ${Number(montoApertura).toFixed(2)}`,
      metadata: {
        cajaId: nuevaCaja.id,
        montoApertura,
      },
    } });

    return {
      id: nuevaCaja.id,
      montoApertura: Number(nuevaCaja.montoApertura),
      cajero: nuevaCaja.usuario.nombre,
      apertura: nuevaCaja.apertura,
      estado: nuevaCaja.estado,
    };
    });
  }

  /**
   * Registra una salida de efectivo (gasto menor de caja chica) durante el turno.
   */
  async registrarEgreso(usuarioId: string, dto: { monto: number; motivo: string; autoriza?: string }) {
    if (!Number.isFinite(dto.monto) || dto.monto <= 0 || typeof dto.motivo !== 'string' || !dto.motivo.trim()) {
      throw new BadRequestException('Indica un monto válido y el motivo de la salida.');
    }
    const { evento, usuario } = await this.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'caja-operaciones'}))`;
    const caja = await tx.caja.findFirst({ where: { estado: EstadoCaja.ABIERTA }, orderBy: { apertura: 'desc' } });
    if (!caja) throw new BadRequestException('No hay una caja abierta para registrar egresos.');
    const usuario = await tx.usuario.findUnique({ where: { id: usuarioId } });
    if (!usuario) throw new NotFoundException('Usuario no encontrado');
    const evento = await tx.auditoriaEvento.create({ data: {
      tipoEvento: 'EGRESO_CAJA',
      usuarioId,
      usuarioNombre: usuario.nombre,
      rolUsuario: usuario.rol,
      descripcion: `Salida de efectivo de caja por Bs. ${Number(dto.monto).toFixed(2)}: ${dto.motivo}`,
      metadata: {
        cajaId: caja.id,
        monto: Number(dto.monto),
        motivo: dto.motivo,
        autoriza: dto.autoriza || usuario.nombre,
      },
    } });
    return { evento, usuario };
    });

    return {
      exito: true,
      mensaje: 'Salida de dinero registrada correctamente.',
      egreso: {
        id: evento?.id,
        monto: Number(dto.monto),
        motivo: dto.motivo,
        autoriza: dto.autoriza || usuario.nombre,
        hora: evento.createdAt,
      },
    };
  }

  /**
   * Obtiene la consolidación de la caja abierta actualmente, incluyendo egresos de caja chica.
   */
  async obtenerCajaActivaConsolidada() {
    const caja = await this.prisma.caja.findFirst({
      where: { estado: EstadoCaja.ABIERTA },
      include: {
        usuario: { select: { nombre: true } },
      },
      orderBy: { apertura: 'desc' },
    });

    if (!caja) {
      return null;
    }

    const totalVentas = Number(caja.totalVentas);
    const totalEfectivo = Number(caja.totalEfectivo);
    const totalTarjeta = Number(caja.totalTarjeta);
    const totalQr = Number(caja.totalQr);
    const montoApertura = Number(caja.montoApertura);

    // Obtener egresos registrados en este turno
    const eventosEgreso = await this.prisma.auditoriaEvento.findMany({
      where: {
        tipoEvento: 'EGRESO_CAJA',
        metadata: { path: ['cajaId'], equals: caja.id },
      },
      orderBy: { createdAt: 'desc' },
    });

    const egresos = eventosEgreso.map((e) => ({
      id: e.id,
      monto: Number((e.metadata as any)?.monto || 0),
      motivo: (e.metadata as any)?.motivo || e.descripcion,
      autoriza: (e.metadata as any)?.autoriza || e.usuarioNombre || 'Personal',
      hora: e.createdAt,
    }));

    const totalEgresosDecimal = egresos.reduce((acc, curr) => acc.plus(curr.monto), new Prisma.Decimal(0));
    const totalEgresos = Number(totalEgresosDecimal);

    // Efectivo físico esperado = Fondo Inicial + Cobrado en Efectivo - Egresos
    const balanceCaja = Number(new Prisma.Decimal(montoApertura).plus(totalEfectivo).minus(totalEgresosDecimal));

    return {
      id: caja.id,
      montoApertura,
      totalVentas,
      totalEfectivo,
      totalTarjeta,
      totalQr,
      totalEgresos,
      balanceCaja,
      egresos,
      estado: caja.estado,
      apertura: caja.apertura,
      cajero: caja.usuario.nombre,
    };
  }

  /**
   * Cierra una caja de forma atómica, deduce egresos y calcula el arqueo final.
   */
  async cerrarCaja(cajaId: string, montoCierre: number, desgloseBilletes?: any, usuarioId?: string) {
    if (!Number.isFinite(montoCierre) || montoCierre < 0) throw new BadRequestException('El efectivo contado debe ser un monto válido y no negativo.');
    const cierre = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'caja-operaciones'}))`;
      const caja = await tx.caja.findUnique({
        where: { id: cajaId },
      });

      if (!caja) {
        throw new NotFoundException(`Caja con ID ${cajaId} no encontrada`);
      }

      if (caja.estado === EstadoCaja.CERRADA) {
        throw new BadRequestException('La caja ya se encuentra cerrada');
      }

      const totalEfectivo = Number(caja.totalEfectivo);
      const montoApertura = Number(caja.montoApertura);

      // Calcular total de egresos en este turno
      const eventosEgreso = await tx.auditoriaEvento.findMany({
        where: {
          tipoEvento: 'EGRESO_CAJA',
          metadata: { path: ['cajaId'], equals: caja.id },
        },
      });
      const totalEgresosDecimal = eventosEgreso.reduce((acc, e) => acc.plus(Number((e.metadata as any)?.monto || 0)), new Prisma.Decimal(0));
      const totalEgresos = Number(totalEgresosDecimal);

      // Efectivo real esperado en gaveta
      const balanceEsperadoDecimal = new Prisma.Decimal(montoApertura).plus(totalEfectivo).minus(totalEgresosDecimal);
      const balanceEsperado = Number(balanceEsperadoDecimal);
      const diferencia = Number(new Prisma.Decimal(montoCierre).minus(balanceEsperadoDecimal)); // > 0: sobrante, < 0: faltante, == 0: cuadrada

      const cajaCerrada = await tx.caja.update({
        where: { id: cajaId },
        data: {
          estado: EstadoCaja.CERRADA,
          cierre: new Date(),
          montoCierre: new Prisma.Decimal(montoCierre),
        },
        include: {
          usuario: { select: { nombre: true, rol: true } },
          _count: { select: { transacciones: true } },
        },
      });

      const responsable = usuarioId ? await tx.usuario.findUnique({ where: { id: usuarioId }, select: { id: true, nombre: true, rol: true } }) : cajaCerrada.usuario;
      await tx.auditoriaEvento.create({ data: {
        tipoEvento: 'CIERRE_CAJA',
        usuarioId: usuarioId || cajaCerrada.usuarioId,
        usuarioNombre: responsable?.nombre || null,
        rolUsuario: responsable?.rol || null,
        descripcion: `Cierre de turno realizado. Efectivo Esperado: Bs. ${balanceEsperado.toFixed(2)} | Efectivo Declarado: Bs. ${montoCierre.toFixed(2)} | Diferencia: Bs. ${diferencia.toFixed(2)}`,
        metadata: {
          cajaId: cajaCerrada.id,
          montoApertura,
          montoCierre,
          totalEfectivo,
          totalQr: Number(cajaCerrada.totalQr),
          totalEgresos,
          balanceEsperado,
          diferencia,
          transaccionesCount: cajaCerrada._count.transacciones,
          desgloseBilletes: desgloseBilletes || null,
        },
      } });

      const result = {
        cajaId: cajaCerrada.id,
        montoApertura: Number(cajaCerrada.montoApertura),
        montoCierre: Number(cajaCerrada.montoCierre),
        totalVentas: Number(cajaCerrada.totalVentas),
        totalEfectivo: Number(cajaCerrada.totalEfectivo),
        totalTarjeta: Number(cajaCerrada.totalTarjeta),
        totalQr: Number(cajaCerrada.totalQr),
        totalEgresos,
        balanceEsperado,
        diferencia,
        transaccionesCount: cajaCerrada._count.transacciones,
        cajero: cajaCerrada.usuario.nombre,
        cerradoPor: responsable?.nombre || null,
        auditoriaDisponible: true,
        apertura: cajaCerrada.apertura,
        cierre: cajaCerrada.cierre,
        estado: cajaCerrada.estado,
        desgloseBilletes: desgloseBilletes || null,
      };

      return result;
    });
    this.gateway.broadcastCajaCerrada(cierre);
    return cierre;
  }

  /**
   * Obtiene el historial de turnos de caja cerrados con métricas de arqueo.
   */
  async obtenerHistorialCajas(limite = 20) {
    const cajas = await this.prisma.caja.findMany({
      where: { estado: EstadoCaja.CERRADA },
      include: {
        usuario: { select: { nombre: true } },
        _count: { select: { transacciones: true } },
      },
      orderBy: { cierre: 'desc' },
      take: limite,
    });

    if (!cajas.length) return [];
    const aperturaMasAntigua = new Date(Math.min(...cajas.map(c => c.apertura.getTime())));
    const cierres = await this.prisma.auditoriaEvento.findMany({
      where: { tipoEvento: 'CIERRE_CAJA', createdAt: { gte: aperturaMasAntigua } },
      orderBy: { createdAt: 'desc' },
      select: { metadata: true, usuarioNombre: true },
    });
    const porCaja = new Map<string, typeof cierres[number]>();
    for (const evento of cierres) {
      const id = (evento.metadata as any)?.cajaId;
      if (id && !porCaja.has(id)) porCaja.set(id, evento);
    }

    return cajas.map((c) => {
      const montoApertura = Number(c.montoApertura);
      const montoCierre = c.montoCierre === null ? null : Number(c.montoCierre);
      const totalVentas = Number(c.totalVentas);
      const totalEfectivo = Number(c.totalEfectivo);
      const totalQr = Number(c.totalQr);
      const totalTarjeta = Number(c.totalTarjeta);
      const evento = porCaja.get(c.id);
      const registro = evento?.metadata as any;
      const auditoriaDisponible = typeof registro?.balanceEsperado === 'number' && typeof registro?.diferencia === 'number' && typeof registro?.totalEgresos === 'number';

      return {
        id: c.id,
        cajero: c.usuario.nombre,
        apertura: c.apertura,
        cierre: c.cierre,
        montoApertura,
        montoCierre,
        totalVentas,
        totalEfectivo,
        totalQr,
        totalTarjeta,
        totalEgresos: auditoriaDisponible ? registro.totalEgresos : null,
        balanceEsperado: auditoriaDisponible ? registro.balanceEsperado : null,
        diferencia: auditoriaDisponible ? registro.diferencia : null,
        cerradoPor: evento?.usuarioNombre || null,
        auditoriaDisponible,
        transaccionesCount: c._count.transacciones,
      };
    });
  }
}

