import { BadRequestException } from '@nestjs/common';
import { PedidosService } from './pedidos.service';

describe('Aviso de pago en efectivo', () => {
  const prisma = {
    pedido: { findFirst: jest.fn(), update: jest.fn() },
  };
  const gateway = { broadcastLlamarMesero: jest.fn(), broadcastMesaEstado: jest.fn() };
  const service = new PedidosService(prisma as any, gateway as any, {} as any, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(service as any, 'buscarMesaPorNumero').mockResolvedValue({ id: 1, numero: 'M01' });
    jest.spyOn(service, 'registrarLlamadaMesero').mockResolvedValue(undefined);
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p1', total: 80 });
    prisma.pedido.update.mockResolvedValue({});
  });

  it.each([0, 79, -1, NaN, Infinity, 80.001, 100000000])('rechaza el importe inválido %s antes de avisar', async (monto) => {
    await expect(service.notificarPagoEfectivo('M01', monto)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.pedido.update).not.toHaveBeenCalled();
    expect(gateway.broadcastLlamarMesero).not.toHaveBeenCalled();
  });

  it('avisa al personal con el monto indicado y el cambio estimado', async () => {
    const resultado = await service.notificarPagoEfectivo('M01', 100);
    expect(resultado).toEqual(expect.objectContaining({ montoPagaCon: 100, cambio: 20 }));
    expect(prisma.pedido.update).toHaveBeenCalledTimes(1);
    expect(gateway.broadcastLlamarMesero).toHaveBeenCalledTimes(1);
  });

  it('permite montos mayores a 200 con dinero combinado', async () => {
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p1', total: 275.5 });
    const resultado = await service.notificarPagoEfectivo('M01', 300);
    expect(resultado).toEqual(expect.objectContaining({ montoPagaCon: 300, cambio: 24.5 }));
  });

  it('permite pagar el monto exacto de una cuenta mayor a 200', async () => {
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p1', total: 275.5 });
    const resultado = await service.notificarPagoEfectivo('M01', 275.5);
    expect(resultado.cambio).toBe(0);
  });

  it('calcula el cambio en centavos sin residuos decimales', async () => {
    prisma.pedido.findFirst.mockResolvedValue({ id: 'p1', total: 100.95 });
    const resultado = await service.notificarPagoEfectivo('M01', 101.1);
    expect(resultado.cambio).toBe(0.15);
  });

  it('guarda los datos de la factura física junto al aviso de efectivo', async () => {
    await service.notificarPagoEfectivo('M01', 100, { solicitada: true, nombre: '  Ana Pérez  ', documento: ' 12345 ' });
    expect(prisma.pedido.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ facturaSolicitada: true, facturaNombre: 'Ana Pérez', facturaDocumento: '12345' }) }));
  });

  it('rechaza los datos incompletos antes de registrar el aviso', async () => {
    await expect(service.notificarPagoEfectivo('M01', 100, { solicitada: true, nombre: 'Ana', documento: ' ' })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.pedido.update).not.toHaveBeenCalled();
  });
});
