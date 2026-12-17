import { EstadoItemPedido, EstadoPedido } from '@prisma/client';
import { PedidosService } from './pedidos.service';

describe('Registro de tiempo hasta estar listo', () => {
  it('guarda la hora al marcar un ítem listo', async () => {
    const prisma = { detallePedido: {
      findUnique: jest.fn().mockResolvedValue({ id: 'i1', pedidoId: 'p1', listoAt: null, pedido: { estado: EstadoPedido.LISTO } }),
      update: jest.fn().mockResolvedValue({ id: 'i1', estadoItem: EstadoItemPedido.LISTO }),
      findMany: jest.fn().mockResolvedValue([{ estadoItem: EstadoItemPedido.LISTO }]),
    } };
    const service = new PedidosService(prisma as any, { broadcastEstadoItem: jest.fn() } as any, {} as any, {} as any);
    await service.actualizarEstadoItem('p1', 'i1', EstadoItemPedido.LISTO);
    expect(prisma.detallePedido.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ estadoItem: EstadoItemPedido.LISTO, listoAt: expect.any(Date) }) }));
  });

  it('mantiene la hora original si se vuelve a marcar listo', async () => {
    const prisma = { detallePedido: {
      findUnique: jest.fn().mockResolvedValue({ id: 'i1', pedidoId: 'p1', listoAt: new Date('2026-12-17T12:00:00Z'), pedido: { estado: EstadoPedido.LISTO } }),
      update: jest.fn().mockResolvedValue({ id: 'i1' }),
      findMany: jest.fn().mockResolvedValue([{ estadoItem: EstadoItemPedido.LISTO }]),
    } };
    const service = new PedidosService(prisma as any, { broadcastEstadoItem: jest.fn() } as any, {} as any, {} as any);
    await service.actualizarEstadoItem('p1', 'i1', EstadoItemPedido.LISTO);
    expect(prisma.detallePedido.update.mock.calls[0][0].data).not.toHaveProperty('listoAt');
  });
});
