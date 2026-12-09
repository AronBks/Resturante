import { INestApplication, CanActivate, ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '@nestjs/passport';
import { it } from '@jest/globals';
import request from 'supertest';
import { CartaController } from './carta.controller';
import { CartaService } from './carta.service';
import { RolesGuard } from '../../common/guards/roles.guard';

describe('API de stock: acceso por rol', () => {
  let app: INestApplication;
  const service = { actualizarStockPlato: jest.fn().mockResolvedValue({ id: 'p1' }), reposicionMasivaStock: jest.fn().mockResolvedValue({ actualizados: 1 }), actualizarDatosYPrecios: jest.fn().mockResolvedValue({ id: 'p1' }) };
  const authSimulada: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      req.user = { id: 'usuario-prueba', rol: req.headers['x-rol-prueba'] };
      return true;
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [CartaController],
      providers: [RolesGuard, { provide: CartaService, useValue: service }],
    }).overrideGuard(AuthGuard('jwt')).useValue(authSimulada).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());

  it.each(['CHEF', 'CAJERO', 'MESERO'])('impide editar precios a %s', async (rol) => {
    await request(app.getHttpServer()).put('/carta/platos/p1/datos-precios').set('x-rol-prueba', rol).send({}).expect(403);
    expect(service.actualizarDatosYPrecios).not.toHaveBeenCalled();
  });
  it('permite editar precios a administración', async () => {
    await request(app.getHttpServer()).put('/carta/platos/p1/datos-precios').set('x-rol-prueba', 'ADMIN').send({}).expect(200);
    expect(service.actualizarDatosYPrecios).toHaveBeenCalledTimes(1);
  });

  it.each(['ADMIN', 'CHEF'])('autoriza ajustes de stock a %s', async (rol) => {
    await request(app.getHttpServer()).patch('/carta/platos/p1/stock').set('x-rol-prueba', rol).send({ stockActual: 2 }).expect(200);
    await request(app.getHttpServer()).post('/carta/stock/bulk').set('x-rol-prueba', rol).send({ items: [] }).expect(201);
    expect(service.actualizarStockPlato).toHaveBeenCalledTimes(1);
    expect(service.reposicionMasivaStock).toHaveBeenCalledTimes(1);
  });
  it.each(['CAJERO', 'MESERO'])('rechaza ajustes de stock a %s sin ejecutar cambios', async (rol) => {
    await request(app.getHttpServer()).patch('/carta/platos/p1/stock').set('x-rol-prueba', rol).send({ stockActual: 2 }).expect(403);
    await request(app.getHttpServer()).post('/carta/stock/bulk').set('x-rol-prueba', rol).send({ items: [] }).expect(403);
    expect(service.actualizarStockPlato).not.toHaveBeenCalled();
    expect(service.reposicionMasivaStock).not.toHaveBeenCalled();
  });
});
