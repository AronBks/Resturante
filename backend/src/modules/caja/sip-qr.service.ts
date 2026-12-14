import {
  Injectable,
  Logger,
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';
import { EstadoMesa, EstadoPedido } from '@prisma/client';

export interface SipQrGenerado {
  alias: string;
  idQr: string;
  idTransaccion: string;
  imagenQr: string;
  fechaVencimiento: string;
  bancoDestino: string;
  cuentaDestino: string;
  titular: string;
  monto: number;
  moneda: string;
  estado: string;
  pagado?: boolean;
  nombreCliente?: string | null;
  numeroOrdenOriginante?: string | null;
  fechaProcesamiento?: string | null;
}

export interface SipEstadoTransaccion {
  alias: string;
  estadoActual: string;
  monto: number | null;
  moneda: string;
  fechaProcesamiento: string | null;
  fechaRegistro: string | null;
  cuentaCliente: string | null;
  nombreCliente: string | null;
  documentoCliente: string | null;
  numeroOrdenOriginante: string | null;
  idQr: string | null;
  pagado: boolean;
}

export interface SipCallbackPayload {
  alias: string;
  numeroOrdenOriginante?: string;
  monto?: number;
  idQr?: string;
  moneda?: string;
  fechaproceso?: string;
  cuentaCliente?: string;
  nombreCliente?: string;
  documentoCliente?: string;
}

interface SipApiEnvelope<T = any> {
  codigo?: string;
  mensaje?: string;
  objeto?: T;
}

@Injectable()
export class SipQrService {
  private readonly logger = new Logger(SipQrService.name);
  private cachedToken: string | null = null;
  private tokenExpiresAt = 0;

  /**
   * Registro en memoria de confirmaciones recibidas vía webhook `confirmaPago`
   * para respuesta inmediata al consultar estado.
   */
  private readonly pagosConfirmados = new Map<
    string,
    {
      payload: SipCallbackPayload;
      recibidoEn: string;
    }
  >();

  /**
   * Registro en memoria del QR activo por mesa (normalizada, ej. M01) para
   * sincronizar Cliente <-> Caja sin generar QRs duplicados para la misma cuenta.
   */
  private readonly qrActivosPorMesa = new Map<string, SipQrGenerado>();

  constructor(private readonly config: ConfigService, private readonly prisma: PrismaService) {}

  private get apiUrl(): string {
    return (
      this.config.get<string>('SIP_API_URL') || 'https://dev-sip.mc4.com.bo:8443'
    ).replace(/\/+$/, '');
  }

  private get username(): string {
    return this.config.get<string>('SIP_USER') || '';
  }

  private get password(): string {
    return this.config.get<string>('SIP_PASSWORD') || '';
  }

  private get apiKey(): string {
    return this.config.get<string>('SIP_API_KEY') || '';
  }

  private get apiKeyServicio(): string {
    return this.config.get<string>('SIP_API_KEY_SERVICIO') || '';
  }

  private get callbackUrl(): string {
    return this.config.get<string>('SIP_CALLBACK') || '000';
  }

  private get titular(): string {
    return (
      this.config.get<string>('SIP_TITULAR') || 'ARANA VALDIVIA ARON JAIRO'
    );
  }

  private assertConfigured(): void {
    if (
      !this.username ||
      !this.password ||
      !this.apiKey ||
      !this.apiKeyServicio
    ) {
      throw new ServiceUnavailableException(
        'La pasarela SIP / Banco BISA no está configurada en las variables de entorno.',
      );
    }
  }

  /**
   * Obtiene y cachea el token JWT de SIP (vigencia oficial: 1 hora; renovamos a los 50 min).
   * Endpoint oficial: POST /autenticacion/v1/generarToken
   */
  private async obtenerToken(forceRefresh = false): Promise<string> {
    this.assertConfigured();

    if (!forceRefresh && this.cachedToken && Date.now() < this.tokenExpiresAt) {
      return this.cachedToken;
    }

    const url = `${this.apiUrl}/autenticacion/v1/generarToken`;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: this.apiKey,
        },
        body: JSON.stringify({
          username: this.username,
          password: this.password,
        }),
      });
    } catch (error) {
      this.logger.error(`Error de red conectando a SIP generarToken: ${error}`);
      throw new BadGatewayException(
        'No se pudo conectar con la pasarela SIP de Banco BISA.',
      );
    }

    const data = (await this.safeJson(res)) as SipApiEnvelope<{
      token?: string;
    }>;

    const token = data?.objeto?.token;
    if (!res.ok || !token) {
      this.logger.error(
        `SIP generarToken falló (HTTP ${res.status}): ${JSON.stringify(data)}`,
      );
      throw new BadGatewayException(
        data?.mensaje ||
          'No se pudo autenticar con la pasarela SIP de Banco BISA.',
      );
    }

    this.cachedToken = token;
    this.tokenExpiresAt = Date.now() + 50 * 60 * 1000;
    return token;
  }

  /**
   * Ejecuta un POST autenticado contra /api/v1/* con reintento automático ante 401.
   */
  private async postAutenticado<T>(
    path: string,
    body: Record<string, unknown>,
    reintentado = false,
  ): Promise<{ status: number; data: SipApiEnvelope<T> }> {
    const token = await this.obtenerToken(reintentado);
    const url = `${this.apiUrl}${path}`;

    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikeyServicio: this.apiKeyServicio,
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      this.logger.error(`Error de red en SIP ${path}: ${error}`);
      throw new BadGatewayException(
        'Error de comunicación con la pasarela SIP de Banco BISA.',
      );
    }

    if (res.status === 401 && !reintentado) {
      this.cachedToken = null;
      this.tokenExpiresAt = 0;
      return this.postAutenticado<T>(path, body, true);
    }

    const data = (await this.safeJson(res)) as SipApiEnvelope<T>;
    return { status: res.status, data };
  }

  /**
   * Genera un código QR Simple en Banco BISA / SIP, o reutiliza el QR activo
   * de la mesa si ya existe para el mismo monto (sincronizando estado real con SIP).
   * Endpoint oficial: POST /api/v1/generaQr
   */
  async generarQr(params: {
    monto: number;
    mesaNumero?: number | string;
    glosa?: string;
    alias?: string;
    forzarNuevo?: boolean;
  }): Promise<SipQrGenerado> {
    const montoNum = Number(params.monto);
    if (!Number.isFinite(montoNum) || montoNum <= 0) {
      throw new BadRequestException(
        'El monto para generar el QR debe ser mayor a Bs. 0.00.',
      );
    }

    const montoRedondeado = Number(montoNum.toFixed(2));
    const mesaKey = this.normalizarMesaKey(params.mesaNumero);

    if (!mesaKey || params.forzarNuevo || params.alias) {
      throw new BadRequestException('Se requiere una mesa válida y no se permite reemplazar el QR activo.');
    }
    const mesa = await this.prisma.mesa.findFirst({ where: { numero: mesaKey, estado: { not: EstadoMesa.LIBRE } } });
    if (!mesa) throw new BadRequestException('No se encontró una mesa ocupada para este QR.');
    const pedido = await this.prisma.pedido.findFirst({
      where: { mesaId: mesa.id, estado: { in: [EstadoPedido.ABIERTO, EstadoPedido.EN_COCINA, EstadoPedido.LISTO, EstadoPedido.ENTREGADO] }, transacciones: { none: {} } },
      orderBy: { createdAt: 'desc' },
    });
    if (!pedido || Math.abs(Number(pedido.total) - montoRedondeado) >= 0.01) {
      throw new BadRequestException('El monto no corresponde al pedido pendiente de la mesa.');
    }
    const nuevoAlias = this.construirAlias(undefined, params.mesaNumero);
    const registro = await this.prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${pedido.id}))`;
      const yaCobrado = await tx.transaccion.findFirst({ where: { pedidoId: pedido.id }, select: { id: true } });
      if (yaCobrado) throw new BadRequestException('La cuenta ya fue cobrada; no se generará otro QR.');
      const existentes = await tx.$queryRaw<Array<{ alias: string; datos: SipQrGenerado | null }>>`
        SELECT alias, datos FROM qr_pagos WHERE pedido_id = ${pedido.id}::uuid`;
      if (existentes.length) return { ...existentes[0], creado: false };
      await tx.$executeRaw`INSERT INTO qr_pagos (pedido_id, alias) VALUES (${pedido.id}::uuid, ${nuevoAlias})`;
      return { alias: nuevoAlias, datos: null, creado: true };
    });
    if (!registro.creado) {
      if (!registro.datos) throw new ServiceUnavailableException('El QR está en proceso o requiere revisión en caja; no genere otro pago.');
      const previo = registro.datos;
      if (!Number.isFinite(Number(previo.monto)) || Math.abs(Number(previo.monto) - montoRedondeado) >= 0.01) {
        throw new BadRequestException('El total de la cuenta cambió y existe un QR anterior. Solicita asistencia en caja antes de pagar.');
      }
      let estado: SipEstadoTransaccion;
      try {
        estado = await this.consultarEstado(registro.alias);
      } catch (error) {
        // Conservar el mismo QR ante un error de consulta; nunca generar otro.
        this.logger.warn(`No se pudo verificar el QR ${registro.alias}: ${error}`);
        return { ...previo, estado: 'DESCONOCIDO', pagado: false };
      }
      const actualizado = { ...previo, estado: estado.estadoActual, pagado: estado.pagado, nombreCliente: estado.nombreCliente, numeroOrdenOriginante: estado.numeroOrdenOriginante, fechaProcesamiento: estado.fechaProcesamiento };
      this.qrActivosPorMesa.set(mesaKey, actualizado);
      return actualizado;
    }
    const alias = nuevoAlias;
    const detalleGlosa = this.construirGlosa(params.glosa, params.mesaNumero);
    const fechaVencimiento = this.formatearFechaVencimiento(1);

    const payload = {
      alias,
      callback: this.callbackUrl,
      detalleGlosa,
      monto: montoRedondeado,
      moneda: 'BOB',
      fechaVencimiento,
      tipoSolicitud: 'API',
      unicoUso: 'true',
    };

    this.logger.log(
      `Solicitando QR SIP: alias=${alias}, monto=${montoRedondeado} BOB, vence=${fechaVencimiento}`,
    );

    const { status, data } = await this.postAutenticado<{
      imagenQr?: string;
      idQr?: string;
      fechaVencimiento?: string;
      bancoDestino?: string;
      cuentaDestino?: string;
      idTransaccion?: string;
    }>('/api/v1/generaQr', payload);

    if (status >= 400 || data?.codigo !== '0000' || !data?.objeto?.imagenQr) {
      const detalle = data?.mensaje || `HTTP ${status}`;
      this.logger.warn(
        `SIP generaQr rechazado (alias=${alias}, codigo=${data?.codigo}): ${detalle}`,
      );
      throw new BadGatewayException(
        `La pasarela SIP / Banco BISA devolvió un error al generar el QR (${detalle}).`,
      );
    }

    const rawBase64 = data.objeto.imagenQr.trim();
    const imagenQr = rawBase64.startsWith('data:image')
      ? rawBase64
      : `data:image/png;base64,${rawBase64}`;

    const generado: SipQrGenerado = {
      alias,
      idQr: data.objeto.idQr || '',
      idTransaccion: data.objeto.idTransaccion || '',
      imagenQr,
      fechaVencimiento: data.objeto.fechaVencimiento || fechaVencimiento,
      bancoDestino: data.objeto.bancoDestino || 'BANCO BISA',
      cuentaDestino: data.objeto.cuentaDestino || '',
      titular: this.titular,
      monto: montoRedondeado,
      moneda: 'BOB',
      estado: 'PENDIENTE',
      pagado: false,
    };

    await this.prisma.$executeRaw`UPDATE qr_pagos SET datos = ${JSON.stringify(generado)}::jsonb WHERE pedido_id = ${pedido.id}::uuid AND alias = ${alias}`;
    this.qrActivosPorMesa.set(mesaKey, generado);
    return generado;
  }

  /**
   * Consulta el estado en tiempo real de una transacción QR en SIP.
   * Endpoint oficial: POST /api/v1/estadoTransaccion
   */
  async consultarEstado(alias: string): Promise<SipEstadoTransaccion> {
    const aliasLimpio = (alias || '').trim();
    if (!aliasLimpio) {
      throw new BadRequestException('El alias del QR es obligatorio.');
    }

    const confirmadoLocal = this.pagosConfirmados.get(aliasLimpio);
    if (confirmadoLocal) {
      const p = confirmadoLocal.payload;
      return {
        alias: aliasLimpio,
        estadoActual: 'PAGADO',
        monto: p.monto !== undefined ? Number(p.monto) : null,
        moneda: p.moneda || 'BOB',
        fechaProcesamiento: p.fechaproceso || confirmadoLocal.recibidoEn,
        fechaRegistro: null,
        cuentaCliente: p.cuentaCliente || null,
        nombreCliente: p.nombreCliente || null,
        documentoCliente: p.documentoCliente || null,
        numeroOrdenOriginante: p.numeroOrdenOriginante || null,
        idQr: p.idQr || null,
        pagado: true,
      };
    }

    const { status, data } = await this.postAutenticado<{
      alias?: string;
      estadoActual?: string;
      monto?: number;
      moneda?: string;
      fechaProcesamiento?: string;
      fechaRegistro?: string;
      cuentaCliente?: string;
      nombreCliente?: string;
      documentoCliente?: string;
      numeroOrdenOriginante?: string;
      idQr?: string;
    }>('/api/v1/estadoTransaccion', { alias: aliasLimpio });

    if (status >= 400 || data?.codigo !== '0000' || !data?.objeto) {
      const detalle = data?.mensaje || `HTTP ${status}`;
      this.logger.warn(
        `SIP estadoTransaccion falló (alias=${aliasLimpio}): ${detalle}`,
      );
      throw new BadGatewayException(
        `No se pudo consultar el estado del QR en SIP (${detalle}).`,
      );
    }

    const obj = data.objeto;
    if (obj.alias !== aliasLimpio || !obj.estadoActual) {
      throw new BadGatewayException('SIP no encontró una transacción para este QR o no devolvió un estado verificable.');
    }
    const estadoActual = obj.estadoActual.toUpperCase();

    const resultado: SipEstadoTransaccion = {
      alias: obj.alias || aliasLimpio,
      estadoActual,
      monto: obj.monto !== undefined ? Number(obj.monto) : null,
      moneda: obj.moneda || 'BOB',
      fechaProcesamiento: obj.fechaProcesamiento || null,
      fechaRegistro: obj.fechaRegistro || null,
      cuentaCliente: obj.cuentaCliente || null,
      nombreCliente: obj.nombreCliente || null,
      documentoCliente: obj.documentoCliente || null,
      numeroOrdenOriginante: obj.numeroOrdenOriginante || null,
      idQr: obj.idQr || null,
      pagado: estadoActual === 'PAGADO',
    };

    this.sincronizarEstadoEnMesa(aliasLimpio, resultado);
    return resultado;
  }

  /**
   * Inhabilita un QR previamente generado en SIP.
   * Endpoint oficial: POST /api/v1/inhabilitarPago
   */
  async inhabilitarQr(
    alias: string,
  ): Promise<{ alias: string; inhabilitado: boolean; mensaje: string }> {
    const aliasLimpio = (alias || '').trim();
    if (!aliasLimpio) {
      throw new BadRequestException('El alias del QR es obligatorio.');
    }

    const { status, data } = await this.postAutenticado(
      '/api/v1/inhabilitarPago',
      { alias: aliasLimpio },
    );

    if (status >= 400 || data?.codigo !== '0000') {
      const detalle = data?.mensaje || `HTTP ${status}`;
      throw new BadGatewayException(
        `No se pudo inhabilitar el QR en SIP (${detalle}).`,
      );
    }

    return {
      alias: aliasLimpio,
      inhabilitado: true,
      mensaje: data.mensaje || 'QR inhabilitado correctamente.',
    };
  }

  async verificarPagoMesa(pedidoId: string, mesaNumero: number | string, monto: number, alias: string): Promise<void> {
    const mesaKey = this.normalizarMesaKey(mesaNumero);
    const registros = await this.prisma.$queryRaw<Array<{ alias: string; datos: SipQrGenerado | null }>>`
      SELECT q.alias, q.datos FROM qr_pagos q JOIN pedidos p ON p.id = q.pedido_id
      JOIN mesas m ON m.id = p.mesa_id WHERE m.numero = ${mesaKey} AND q.alias = ${alias} AND p.id = ${pedidoId}::uuid
      AND NOT EXISTS (SELECT 1 FROM transacciones t WHERE t.pedido_id = p.id)`;
    const qr = registros[0]?.datos;
    if (!qr || registros[0].alias !== alias || Math.abs(qr.monto - monto) >= 0.01) {
      throw new BadRequestException('El QR no corresponde al monto y la mesa del pedido.');
    }
    const estado = await this.consultarEstado(alias);
    if (!estado.pagado || estado.monto === null || Math.abs(estado.monto - monto) >= 0.01 || estado.moneda !== 'BOB') {
      throw new BadRequestException('El banco no ha confirmado el pago por el monto de la cuenta.');
    }
  }

  /**
   * Libera el QR cacheado de una mesa cuando Caja completa el cobro.
   */
  limpiarQrMesa(mesaNumero?: number | string): void {
    const mesaKey = this.normalizarMesaKey(mesaNumero);
    if (mesaKey) {
      this.qrActivosPorMesa.delete(mesaKey);
    }
  }

  private sincronizarEstadoEnMesa(
    alias: string,
    estado: SipEstadoTransaccion,
  ): void {
    for (const [key, qr] of this.qrActivosPorMesa.entries()) {
      if (qr.alias === alias) {
        this.qrActivosPorMesa.set(key, {
          ...qr,
          estado: estado.estadoActual,
          pagado: estado.pagado,
          nombreCliente: estado.nombreCliente,
          numeroOrdenOriginante: estado.numeroOrdenOriginante,
          fechaProcesamiento: estado.fechaProcesamiento,
        });
      }
    }
  }

  private normalizarMesaKey(mesaNumero?: number | string): string {
    if (mesaNumero === undefined || mesaNumero === null) return '';
    const raw = String(mesaNumero).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!raw) return '';
    const digits = raw.replace(/^M/, '');
    if (/^\d+$/.test(digits)) {
      return `M${digits.padStart(2, '0')}`;
    }
    return raw;
  }

  /**
   * Valida el encabezado Authorization: Basic cuando SIP_CALLBACK_USER y SIP_CALLBACK_PASS
   * están configurados en las variables de entorno.
   */
  validarBasicAuthCallback(authHeader?: string): boolean {
    const expectedUser = this.config.get<string>('SIP_CALLBACK_USER') || '';
    const expectedPass = this.config.get<string>('SIP_CALLBACK_PASS') || '';
    if (!expectedUser || !expectedPass) {
      return false;
    }

    if (!authHeader || !authHeader.startsWith('Basic ')) {
      return false;
    }

    try {
      const base64 = authHeader.slice(6).trim();
      const decoded = Buffer.from(base64, 'base64').toString('utf8');
      const sepIndex = decoded.indexOf(':');
      if (sepIndex === -1) return false;
      const user = decoded.slice(0, sepIndex);
      const pass = decoded.slice(sepIndex + 1);
      return user === expectedUser && pass === expectedPass;
    } catch {
      return false;
    }
  }

  /**
   * Procesa el callback `confirmaPago` enviado por SIP al confirmarse un pago.
   */
  registrarCallbackPago(payload: SipCallbackPayload): {
    codigo: string;
    mensaje: string;
  } {
    const alias = (payload?.alias || '').trim();
    if (alias) {
      this.pagosConfirmados.set(alias, {
        payload,
        recibidoEn: new Date().toISOString(),
      });
      for (const [key, qr] of this.qrActivosPorMesa.entries()) {
        if (qr.alias === alias) {
          this.qrActivosPorMesa.set(key, {
            ...qr,
            estado: 'PAGADO',
            pagado: true,
            nombreCliente: payload.nombreCliente || null,
            numeroOrdenOriginante: payload.numeroOrdenOriginante || null,
            fechaProcesamiento: payload.fechaproceso || new Date().toISOString(),
          });
        }
      }
      this.logger.log(
        `Callback SIP confirmaPago recibido: alias=${alias}, monto=${payload.monto}, orden=${payload.numeroOrdenOriginante}`,
      );
    }
    return {
      codigo: '0000',
      mensaje: 'Registro Exitoso',
    };
  }

  private construirAlias(alias?: string, mesaNumero?: number | string): string {
    if (alias && alias.trim()) {
      return alias
        .trim()
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 30);
    }
    const mesaPart = mesaNumero !== undefined ? `M${mesaNumero}` : 'QR';
    const stamp = Date.now().toString(36).toUpperCase();
    return `TUKUY${mesaPart}${stamp}`.replace(/[^a-zA-Z0-9]/g, '').slice(0, 30);
  }

  private construirGlosa(glosa?: string, mesaNumero?: number | string): string {
    const base =
      glosa?.trim() ||
      (mesaNumero !== undefined
        ? `Consumo Mesa ${mesaNumero} Tukuy`
        : 'Consumo Tukuypaj');
    return base.slice(0, 30);
  }

  private formatearFechaVencimiento(diasAdelante = 1): string {
    const fecha = new Date();
    fecha.setDate(fecha.getDate() + diasAdelante);
    const dd = String(fecha.getDate()).padStart(2, '0');
    const mm = String(fecha.getMonth() + 1).padStart(2, '0');
    const yyyy = fecha.getFullYear();
    return `${dd}/${mm}/${yyyy}`;
  }

  private async safeJson(res: Response): Promise<SipApiEnvelope> {
    const text = await res.text();
    if (!text) return {};
    try {
      return JSON.parse(text) as SipApiEnvelope;
    } catch {
      return { mensaje: text.slice(0, 200) };
    }
  }
}
