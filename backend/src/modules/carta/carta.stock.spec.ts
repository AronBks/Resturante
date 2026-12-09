import { BadRequestException } from '@nestjs/common';
import { CartaService } from './carta.service';

describe('CartaService: ajustes de stock', () => {
  const plato = { id: 'p1', nombre: 'Plato', stockActual: null, controlarStock: false, stockMinimo: 3, disponible: false, categoria: { nombre: 'Platos' } };
  const prisma = { plato: { findUnique: jest.fn(), update: jest.fn() } };
  const cartaGateway = { broadcastStock: jest.fn() };
  const pedidosGateway = { server: { emit: jest.fn() } };
  const auditoria = { registrarEvento: jest.fn() };
  let service: CartaService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma.plato.findUnique.mockResolvedValue(plato);
    prisma.plato.update.mockImplementation(async ({ data }) => ({ ...plato, ...data }));
    service = new CartaService(prisma as any, cartaGateway as any, pedidosGateway as any, auditoria as any);
  });

  it('cambiar solo la alerta mínima conserva el stock ilimitado y el estado desactivado', async () => {
    await service.actualizarStockPlato('p1', { stockMinimo: 2 }, { rol: 'CHEF' });
    expect(prisma.plato.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ stockActual: null, controlarStock: false, disponible: false, stockMinimo: 2 }),
    }));
  });

  it('rechaza cantidades negativas y no enteras', async () => {
    await expect(service.actualizarStockPlato('p1', { stockActual: -1 })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.actualizarStockPlato('p1', { stockMinimo: 1.5 })).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.plato.update).not.toHaveBeenCalled();
  });
});
