import { CajaService } from './caja.service';
import { MetodoPagoDto } from './dto/registrar-pago.dto';

describe('Registro de efectivo y cambio', () => {
  it('no crea una caja automáticamente cuando no hay un turno abierto', async () => {
    const pedido = { id: 'p1', total: 80, mesaId: 1, estado: 'ABIERTO', mesa: { id: 1, numero: 'M01' }, mesero: { nombre: 'Mesero' }, detalles: [] };
    const tx = {
      $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([]),
      pedido: { findUnique: jest.fn().mockResolvedValue(pedido) },
      transaccion: { findFirst: jest.fn().mockResolvedValue(null) },
      caja: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn() },
    };
    const servicio = new CajaService({ $transaction: jest.fn(fn => fn(tx)) } as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(servicio.registrarPago('usuario', { pedidoId: 'p1', metodoPago: MetodoPagoDto.EFECTIVO, montoRecibido: 80 })).rejects.toThrow('Abre un turno de caja');
    expect(tx.caja.create).not.toHaveBeenCalled();
  });
  it('registra efectivo con QR anterior sin consultar el banco y conserva la referencia', async () => {
    const pedido = { id: 'p1', total: 80, mesaId: 1, estado: 'ABIERTO', mesa: { id: 1, numero: 'M01' }, mesero: { nombre: 'Mesero' }, detalles: [] };
    const tx = {
      $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QR1' }]),
      pedido: { findUnique: jest.fn().mockResolvedValue(pedido), update: jest.fn() },
      transaccion: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 't1', createdAt: new Date() }), count: jest.fn().mockResolvedValue(1) },
      caja: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }), update: jest.fn() }, mesa: { update: jest.fn() }, usuario: { findUnique: jest.fn().mockResolvedValue({ nombre: 'Cajero' }) },
      auditoriaEvento: { create: jest.fn() },
    };
    const prisma = { $transaction: jest.fn(fn => fn(tx)) };
    const gateway = { broadcastMesaEstado: jest.fn(), broadcastEstadoPedido: jest.fn(), broadcastTransaccionCreada: jest.fn(), broadcastPagoConfirmado: jest.fn() };
    const carta = { broadcastPagoConfirmadoPublico: jest.fn(), broadcastEstadoPedidoPublico: jest.fn() };
    const sip = { consultarEstado: jest.fn().mockResolvedValue({ estadoActual: 'PENDIENTE' }), limpiarQrMesa: jest.fn() };
    const service = new CajaService(prisma as any, gateway as any, carta as any, { removerLlamadaMesero: jest.fn() } as any, { registrarEvento: jest.fn() } as any, sip as any);
    const dto = { pedidoId: 'p1', metodoPago: MetodoPagoDto.EFECTIVO, montoRecibido: 80 };
    const result = await service.registrarPago('usuario', dto, 'CAJERO');
    expect(result).toEqual(expect.objectContaining({ metodoPago: 'EFECTIVO', montoRecibido: 80, cambio: 0 }));
    expect(tx.auditoriaEvento.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ usuarioId: 'usuario', tipoEvento: 'CAMBIO_METODO_CON_QR', metadata: expect.objectContaining({ alias: 'QR1', estadoQr: 'NO_CONSULTADO' }) }) }));
    expect(tx.transaccion.create).toHaveBeenCalledTimes(1);
    expect(sip.consultarEstado).not.toHaveBeenCalled();
  });

  it('muestra en el historial el importe real reconstruido desde el cobro y su cambio', async () => {
    const prisma = { transaccion: { findMany: jest.fn().mockResolvedValue([{
      id: 't1', monto: 80, cambio: 0, metodoPago: 'EFECTIVO', createdAt: new Date(), nit: null, razonSocial: null,
      caja: { usuario: { nombre: 'Cajero' } },
      pedido: { subtotal: 80, montoPagaCon: 100, mesa: { numero: 'M01' }, mesero: { nombre: 'Mesero' }, detalles: [] },
    }]) } };
    const service = new CajaService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const historial = await service.obtenerTransaccionesHoy();
    expect(historial[0]).toEqual(expect.objectContaining({ total: 80, montoRecibido: 80, cambio: 0 }));
  });

  it('mantiene la referencia, variante y responsable del turno en el historial sin incluir ítems cancelados', async () => {
    const prisma = { transaccion: { findMany: jest.fn().mockResolvedValue([{
      id: 'abc-123', monto: 80, cambio: 20, metodoPago: 'EFECTIVO', createdAt: new Date('2026-12-17T16:00:00Z'),
      caja: { usuario: { nombre: 'Ana' } },
      pedido: { subtotal: 80, canalOrigen: 'MESERO_POS', mesa: { numero: 'M01' }, mesero: { nombre: 'Carlos' }, detalles: [
        { estadoItem: 'ENTREGADO', varianteNombreSnapshot: 'Medio', plato: { nombre: 'Pique' }, cantidad: 1, precioUnitario: 80 },
        { estadoItem: 'CANCELADO', plato: { nombre: 'Refresco' }, cantidad: 1, precioUnitario: 20 },
      ] },
    }]) } };
    const service = new CajaService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const [cobro] = await service.obtenerTransaccionesHoy();
    expect(cobro).toEqual(expect.objectContaining({ nroRecibo: 'TKY-ABC-123', montoRecibido: 100, cambio: 20, cajeroEsResponsableTurno: true }));
    expect(cobro.items).toHaveLength(1);
    expect(cobro.items[0].nombre).toBe('Pique (Medio)');
  });

  it('registra efectivo real aunque se hubiera elegido QR, si no se generó un código', async () => {
    const pedido = { id: 'p1', total: 80, subtotal: 80, metodoPagoPreferido: 'QR', montoPagaCon: 100, mesaId: 1, estado: 'ABIERTO', mesa: { id: 1, numero: 'M01' }, mesero: { nombre: 'Mesero' }, detalles: [] };
    const tx = {
      $executeRaw: jest.fn().mockResolvedValue(0),
      $queryRaw: jest.fn().mockResolvedValue([]),
      pedido: { findUnique: jest.fn().mockResolvedValue(pedido), update: jest.fn().mockResolvedValue({}) },
      transaccion: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 't1', createdAt: new Date(), nit: null, razonSocial: null }), count: jest.fn().mockResolvedValue(1) },
      caja: { findFirst: jest.fn().mockResolvedValue({ id: 'c1' }), update: jest.fn().mockResolvedValue({}) },
      mesa: { update: jest.fn().mockResolvedValue({}) },
      usuario: { findUnique: jest.fn().mockResolvedValue({ nombre: 'Cajero' }) },
    };
    const prisma = { $transaction: jest.fn((fn) => fn(tx)) };
    const gateway = { broadcastMesaEstado: jest.fn(), broadcastEstadoPedido: jest.fn(), broadcastTransaccionCreada: jest.fn(), broadcastPagoConfirmado: jest.fn() };
    const carta = { broadcastPagoConfirmadoPublico: jest.fn(), broadcastEstadoPedidoPublico: jest.fn() };
    const pedidos = { removerLlamadaMesero: jest.fn().mockResolvedValue(undefined) };
    const auditoria = { registrarEvento: jest.fn().mockResolvedValue(undefined) };
    const sip = { limpiarQrMesa: jest.fn() };
    const service = new CajaService(prisma as any, gateway as any, carta as any, pedidos as any, auditoria as any, sip as any);
    const resultado = await service.registrarPago('usuario', { pedidoId: 'p1', metodoPago: MetodoPagoDto.EFECTIVO, montoRecibido: 80 });

    expect(resultado).toEqual(expect.objectContaining({ total: 80, montoRecibido: 80, cambio: 0 }));
    expect(Number(tx.transaccion.create.mock.calls[0][0].data.cambio)).toBe(0);
    expect(Number(tx.caja.update.mock.calls[0][0].data.totalEfectivo.increment)).toBe(80);
    expect(carta.broadcastPagoConfirmadoPublico).toHaveBeenCalledWith('M01', expect.objectContaining({ montoRecibido: 80, cambio: 0 }));
    expect(auditoria.registrarEvento).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ montoRecibido: 80, cambio: 0 }) }));
  });
});
