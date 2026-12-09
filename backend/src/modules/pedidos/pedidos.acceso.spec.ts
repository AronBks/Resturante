import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '@nestjs/passport';
import { it } from '@jest/globals';
import request from 'supertest';
import { PedidosController } from './pedidos.controller';
import { PedidosService } from './pedidos.service';
import { IaPedidosService } from './ia-pedidos.service';
import { PedidosGateway } from './pedidos.gateway';
import { CartaGateway } from '../carta/carta.gateway';
import { RolesGuard } from '../../common/guards/roles.guard';

describe('API de pedidos: acceso por rol', () => {
  let app: INestApplication;
  const service = {
    crearPedido: jest.fn().mockResolvedValue({ id: 'pedido' }),
    obtenerPedidosActivos: jest.fn().mockResolvedValue([]),
    reabrirComanda: jest.fn(),
    actualizarEstadoItem: jest.fn(),
    servirTodosLosItems: jest.fn(),
    actualizarEstadoPedido: jest.fn(),
  };
  const auth: CanActivate = {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest();
      req.user = { id: 'usuario', rol: req.headers['x-rol-prueba'] };
      return true;
    },
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PedidosController],
      providers: [RolesGuard, { provide: PedidosService, useValue: service },
        { provide: IaPedidosService, useValue: {} },
        { provide: PedidosGateway, useValue: {} },
        { provide: CartaGateway, useValue: {} }],
    }).overrideGuard(AuthGuard('jwt')).useValue(auth).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());

  it.each(['ADMIN', 'MESERO'])('permite crear pedidos a %s', async (rol) => {
    await request(app.getHttpServer()).post('/pedidos').set('x-rol-prueba', rol).send({ mesaId: 1, items: [] }).expect(201);
    expect(service.crearPedido).toHaveBeenCalledTimes(1);
  });

  it.each(['CAJERO', 'CHEF'])('impide crear pedidos a %s', async (rol) => {
    await request(app.getHttpServer()).post('/pedidos').set('x-rol-prueba', rol).send({ mesaId: 1, items: [] }).expect(403);
    expect(service.crearPedido).not.toHaveBeenCalled();
  });

  it('permite a caja consultar pedidos, pero no modificarlos', async () => {
    const http = request(app.getHttpServer());
    await http.get('/pedidos/activos').set('x-rol-prueba', 'CAJERO').expect(200);
    await http.post('/pedidos/reabrir-comanda').set('x-rol-prueba', 'CAJERO').send({ mesaNumero: 'M01' }).expect(403);
    await http.patch('/pedidos/p1/items/i1/estado').set('x-rol-prueba', 'CAJERO').send({ estado: 'LISTO' }).expect(403);
    await http.post('/pedidos/p1/servir-todos').set('x-rol-prueba', 'CAJERO').expect(403);
    await http.patch('/pedidos/p1/estado').set('x-rol-prueba', 'CAJERO').send({ estado: 'LISTO' }).expect(403);
    expect(service.obtenerPedidosActivos).toHaveBeenCalledTimes(1);
    expect(service.reabrirComanda).not.toHaveBeenCalled();
    expect(service.actualizarEstadoItem).not.toHaveBeenCalled();
    expect(service.servirTodosLosItems).not.toHaveBeenCalled();
    expect(service.actualizarEstadoPedido).not.toHaveBeenCalled();
  });
});
