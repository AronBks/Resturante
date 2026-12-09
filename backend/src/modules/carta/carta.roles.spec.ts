import 'reflect-metadata';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from '../../common/guards/roles.guard';
import { CartaController } from './carta.controller';

describe('Permisos de carta y stock', () => {
  const guard = new RolesGuard(new Reflector());
  const context = (handler: Function, rol: string) => ({
    getHandler: () => handler,
    getClass: () => CartaController,
    switchToHttp: () => ({ getRequest: () => ({ user: { rol } }) }),
  }) as unknown as ExecutionContext;

  for (const handler of [CartaController.prototype.actualizarStockPlato, CartaController.prototype.reposicionMasivaStock]) {
    it(`permite stock a cocina y administración y lo deniega a caja y meseros: ${handler.name}`, () => {
      for (const rol of ['ADMIN', 'CHEF']) expect(guard.canActivate(context(handler, rol))).toBe(true);
      for (const rol of ['CAJERO', 'MESERO']) expect(() => guard.canActivate(context(handler, rol))).toThrow(ForbiddenException);
    });
  }

  it('reserva la edición de platos y precios a administración', () => {
    for (const handler of [CartaController.prototype.updatePlato, CartaController.prototype.updateVariantePrecio]) {
      expect(guard.canActivate(context(handler, 'ADMIN'))).toBe(true);
      for (const rol of ['CHEF', 'CAJERO', 'MESERO']) {
        expect(() => guard.canActivate(context(handler, rol))).toThrow(ForbiddenException);
      }
    }
  });
});
