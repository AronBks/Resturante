import { BadGatewayException, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SipQrService } from './sip-qr.service';

describe('SipQrService: confirmación de pagos', () => {
  const prisma = { $queryRaw: jest.fn() };
  const config = (values: Record<string, string> = {}) =>
    ({ get: (key: string) => values[key] } as ConfigService);

  it('rechaza callbacks si faltan las credenciales o son incorrectas', () => {
    expect(new SipQrService(config(), prisma as any).validarBasicAuthCallback()).toBe(false);
    expect(new SipQrService(config({ SIP_CALLBACK_USER: 'banco' }), prisma as any).validarBasicAuthCallback()).toBe(false);
    const service = new SipQrService(config({ SIP_CALLBACK_USER: 'banco', SIP_CALLBACK_PASS: 'clave' }), prisma as any);
    expect(service.validarBasicAuthCallback('Basic ' + Buffer.from('banco:incorrecta').toString('base64'))).toBe(false);
    expect(service.validarBasicAuthCallback('Basic ' + Buffer.from('banco:clave').toString('base64'))).toBe(true);
  });

  it('solo acepta un QR pagado de la mesa y por el importe correcto', async () => {
    const service = new SipQrService(config(), prisma as any);
    prisma.$queryRaw.mockImplementation((_strings: unknown, mesa: string, alias: string, pedido: string) => Promise.resolve(mesa === 'M01' && alias === 'qr1' && pedido === 'pedido1' ? [{ alias: 'qr1', datos: { alias: 'qr1', monto: 50 } }] : []));
    const consultar = jest.spyOn(service, 'consultarEstado').mockResolvedValue({
      alias: 'qr1', estadoActual: 'PAGADO', monto: 50, moneda: 'BOB', pagado: true,
      fechaProcesamiento: null, fechaRegistro: null, cuentaCliente: null,
      nombreCliente: null, documentoCliente: null, numeroOrdenOriginante: null, idQr: null,
    });
    await expect(service.verificarPagoMesa('pedido1', 1, 50, 'qr1')).resolves.toBeUndefined();
    await expect(service.verificarPagoMesa('otro', 1, 50, 'qr1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.verificarPagoMesa('pedido1', 2, 50, 'qr1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.verificarPagoMesa('pedido1', 1, 51, 'qr1')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.verificarPagoMesa('pedido1', 1, 50, 'otro')).rejects.toBeInstanceOf(BadRequestException);
    consultar.mockResolvedValueOnce({ ...(await service.consultarEstado('qr1')), monto: 49 });
    await expect(service.verificarPagoMesa('pedido1', 1, 50, 'qr1')).rejects.toBeInstanceOf(BadRequestException);
    consultar.mockResolvedValueOnce({ ...(await service.consultarEstado('qr1')), pagado: false });
    await expect(service.verificarPagoMesa('pedido1', 1, 50, 'qr1')).rejects.toBeInstanceOf(BadRequestException);
  });
  it('no interpreta una transaccion inexistente como pendiente', async () => {
    const service = new SipQrService(config(), prisma as any);
    jest.spyOn(service as any, 'postAutenticado').mockResolvedValue({
      status: 200,
      data: { codigo: '0000', objeto: { alias: 'No se encontro una transaccion', estadoActual: null } },
    });
    await expect(service.consultarEstado('qr-inexistente')).rejects.toBeInstanceOf(BadGatewayException);
  });
  it('no vuelve a solicitar un QR cuando ya existe una reserva con el mismo alias', async () => {
    const tx = { transaccion: { findFirst: jest.fn().mockResolvedValue(null) }, $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QRIGUAL', datos: null }]) };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) },
      pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 50 }) },
      $transaction: (fn: (tx: unknown) => unknown) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    jest.spyOn(service as any, 'construirAlias').mockReturnValue('QRIGUAL');
    const bank = jest.spyOn(service as any, 'postAutenticado');
    await expect(service.generarQr({ mesaNumero: 'M01', monto: 50 })).rejects.toThrow();
    expect(bank).not.toHaveBeenCalled();
  });
  it('no solicita un QR si el pedido fue cobrado mientras esperaba el bloqueo', async () => {
    const tx = { transaccion: { findFirst: jest.fn().mockResolvedValue({ id: 'cobro1' }) }, $executeRaw: jest.fn(), $queryRaw: jest.fn() };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) }, pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 50 }) }, $transaction: (fn: any) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    const bank = jest.spyOn(service as any, 'postAutenticado');
    await expect(service.generarQr({ mesaNumero: 'M01', monto: 50 })).rejects.toThrow('ya fue cobrada');
    expect(bank).not.toHaveBeenCalled();
  });

  it('reutiliza el QR de la cuenta sin solicitar otro al banco', async () => {
    const previo = { alias: 'QR1', monto: 80, estado: 'PENDIENTE', imagenQr: 'data:image/png;base64,AA' };
    const tx = { transaccion: { findFirst: jest.fn().mockResolvedValue(null) }, $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QR1', datos: previo }]) };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) }, pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 80 }) }, $transaction: (fn: any) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    jest.spyOn(service, 'consultarEstado').mockResolvedValue({ alias: 'QR1', estadoActual: 'PENDIENTE', monto: 80, moneda: 'BOB', pagado: false, fechaProcesamiento: null, fechaRegistro: null, cuentaCliente: null, nombreCliente: null, documentoCliente: null, numeroOrdenOriginante: null, idQr: null });
    const bank = jest.spyOn(service as any, 'postAutenticado');
    expect((await service.generarQr({ mesaNumero: 'M01', monto: 80 })).alias).toBe('QR1');
    expect((await service.generarQr({ mesaNumero: 'M01', monto: 80 })).alias).toBe('QR1');
    expect(bank).not.toHaveBeenCalled();
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2);
  });

  it('bloquea el QR anterior si cambió el total de la cuenta', async () => {
    const tx = { transaccion: { findFirst: jest.fn().mockResolvedValue(null) }, $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QR1', datos: { alias: 'QR1', monto: 80 } }]) };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) }, pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 100 }) }, $transaction: (fn: any) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    const bank = jest.spyOn(service as any, 'postAutenticado');
    await expect(service.generarQr({ mesaNumero: 'M01', monto: 100 })).rejects.toThrow('total de la cuenta cambió');
    expect(bank).not.toHaveBeenCalled();
  });

  it('conserva el mismo QR con estado desconocido si falla la consulta al banco', async () => {
    const tx = { transaccion: { findFirst: jest.fn().mockResolvedValue(null) }, $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QR1', datos: { alias: 'QR1', monto: 80 } }]) };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) }, pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 80 }) }, $transaction: (fn: any) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    jest.spyOn(service, 'consultarEstado').mockRejectedValue(new Error('sin conexión'));
    expect(await service.generarQr({ mesaNumero: 'M01', monto: 80 })).toEqual(expect.objectContaining({ alias: 'QR1', estado: 'DESCONOCIDO', pagado: false }));
  });
});
