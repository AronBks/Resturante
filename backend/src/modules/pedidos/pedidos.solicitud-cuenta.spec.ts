import { BadRequestException } from '@nestjs/common';
import { PedidosService } from './pedidos.service';

describe('Solicitud de cuenta sin comanda', () => {
  const prisma = {
    mesa: { findUnique: jest.fn(), update: jest.fn() },
    pedido: { findFirst: jest.fn(), update: jest.fn() },
  };
  const gateway = { broadcastMesaEstado: jest.fn(), broadcastLlamarMesero: jest.fn() };
  const auditoria = { registrarEvento: jest.fn() };
  const carta = { broadcastCuentaSolicitada: jest.fn() };
  const service = new PedidosService(prisma as any, gateway as any, auditoria as any, carta as any);

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(service as any, 'buscarMesaPorNumero').mockResolvedValue({ id: 1, numero: 'M01', estado: 'LIBRE' });
    prisma.mesa.findUnique.mockResolvedValue({ id: 1, numero: 'M01', estado: 'LIBRE' });
    prisma.pedido.findFirst.mockResolvedValue(null);
  });

  it('rechaza solicitar la cuenta sin cambiar la mesa ni emitir avisos', async () => {
    await expect(service.solicitarCuenta('M01')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.mesa.update).not.toHaveBeenCalled();
    expect(prisma.pedido.update).not.toHaveBeenCalled();
    expect(gateway.broadcastLlamarMesero).not.toHaveBeenCalled();
    expect(carta.broadcastCuentaSolicitada).not.toHaveBeenCalled();
    expect(auditoria.registrarEvento).not.toHaveBeenCalled();
  });

  it('también rechaza una llamada de cobro sin comanda', async () => {
    await expect(service.registrarLlamadaMesero('M01', 'Solicitud de cuenta', 1)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.mesa.update).not.toHaveBeenCalled();
    expect(auditoria.registrarEvento).not.toHaveBeenCalled();
  });

  it('permite solicitar la cuenta cuando existe una comanda pendiente', async () => {
    prisma.pedido.findFirst.mockResolvedValue({ id: 'pedido-1', total: 80 });
    await expect(service.solicitarCuenta('M01')).resolves.toEqual(expect.objectContaining({ exito: true }));
    expect(prisma.pedido.update).toHaveBeenCalledTimes(1);
    expect(prisma.mesa.update).toHaveBeenCalled();
    expect(gateway.broadcastLlamarMesero).toHaveBeenCalledTimes(1);
  });

  it('guarda la solicitud de factura para el aviso de pago QR', async () => {
    prisma.pedido.findFirst.mockResolvedValue({ id: 'pedido-1', total: 80 });
    await service.solicitarCuenta('M01', 'QR', undefined, { solicitada: true, nombre: 'Cliente', documento: '123456' });
    expect(prisma.pedido.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ facturaSolicitada: true, facturaNombre: 'Cliente', facturaDocumento: '123456' }) }));
  });
});
