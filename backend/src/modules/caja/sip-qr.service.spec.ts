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
    const tx = { $executeRaw: jest.fn(), $queryRaw: jest.fn().mockResolvedValue([{ alias: 'QRIGUAL', datos: null }]) };
    const db = { mesa: { findFirst: jest.fn().mockResolvedValue({ id: 1 }) },
      pedido: { findFirst: jest.fn().mockResolvedValue({ id: 'pedido1', total: 50 }) },
      $transaction: (fn: (tx: unknown) => unknown) => fn(tx) };
    const service = new SipQrService(config(), db as any);
    jest.spyOn(service as any, 'construirAlias').mockReturnValue('QRIGUAL');
    const bank = jest.spyOn(service as any, 'postAutenticado');
    await expect(service.generarQr({ mesaNumero: 'M01', monto: 50 })).rejects.toThrow();
    expect(bank).not.toHaveBeenCalled();
  });
});
