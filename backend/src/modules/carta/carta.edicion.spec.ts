import { BadRequestException } from '@nestjs/common';
import { CartaService } from './carta.service';

describe('Edición de producto y precios', () => {
  const tx = {
    plato: { findUnique: jest.fn(), update: jest.fn() },
    variantePlato: { update: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((fn) => fn(tx)) };
  const gateway = { server: { emit: jest.fn() } };
  const service = new CartaService(prisma as any, gateway as any, gateway as any, {} as any);

  beforeEach(() => {
    jest.clearAllMocks();
    tx.plato.findUnique.mockResolvedValue({ id: 'p1', variantes: [{ id: 'v1' }, { id: 'v2' }] });
    tx.plato.update.mockResolvedValue({ id: 'p1' });
    tx.variantePlato.update.mockResolvedValue({});
  });

  it('guarda nombre y precios dentro de una sola transacción', async () => {
    await service.actualizarDatosYPrecios('p1', { nombre: ' Pique ', descripcion: '', precioVenta: 10, variantes: [{ id: 'v1', precio: 10 }, { id: 'v2', precio: 20 }] });
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.variantePlato.update).toHaveBeenCalledTimes(2);
    expect(tx.plato.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ nombre: 'Pique', precioVenta: 10 }) }));
  });

  it('rechaza precios inválidos y presentaciones de otro producto', async () => {
    await expect(service.actualizarDatosYPrecios('p1', { nombre: 'Pique', descripcion: '', precioVenta: 10, variantes: [{ id: 'v1', precio: 0 }] })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.actualizarDatosYPrecios('p1', { nombre: 'Pique', descripcion: '', precioVenta: 10, variantes: [{ id: 'v1', precio: 10 }, { id: 'otra', precio: 20 }] })).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.variantePlato.update).not.toHaveBeenCalled();
    expect(tx.plato.update).not.toHaveBeenCalled();
  });
});
