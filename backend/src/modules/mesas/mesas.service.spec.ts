import { MesasService } from './mesas.service';

describe('MesasService: pedidos vigentes', () => {
  it('excluye pedidos cobrados al listar y consultar mesas', async () => {
    const prisma = { mesa: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn().mockResolvedValue({ id: 1 }) } };
    const service = new MesasService(prisma as any, {} as any, {} as any);
    await service.findAll();
    await service.findOne(1);
    for (const query of [prisma.mesa.findMany.mock.calls[0][0], prisma.mesa.findUnique.mock.calls[0][0]]) {
      expect(query.include.pedidos.where.transacciones).toEqual({ none: {} });
      expect(query.include.pedidos.where.estado.in).toContain('ENTREGADO');
    }
  });
});
