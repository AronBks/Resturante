import { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { AuthGuard } from '@nestjs/passport';
import request from 'supertest';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AuditoriaController } from './auditoria.controller';
import { AuditoriaService } from './auditoria.service';

describe('Acceso a la consulta de actividad', () => {
  let app: INestApplication;
  const service = { consultarActividad: jest.fn().mockResolvedValue({ eventos: [], siguienteCursor: null }) };
  const auth: CanActivate = { canActivate(context: ExecutionContext) { const req = context.switchToHttp().getRequest(); req.user = { rol: req.headers['x-rol-prueba'] }; return true; } };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [AuditoriaController], providers: [RolesGuard, { provide: AuditoriaService, useValue: service }] }).overrideGuard(AuthGuard('jwt')).useValue(auth).compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => app.close());
  beforeEach(() => jest.clearAllMocks());

  it('permite consultar al administrador', async () => {
    await request(app.getHttpServer()).get('/auditoria/consulta').set('x-rol-prueba', 'ADMIN').expect(200);
    expect(service.consultarActividad).toHaveBeenCalledTimes(1);
  });

  it('deniega la consulta al cajero', async () => {
    await request(app.getHttpServer()).get('/auditoria/consulta').set('x-rol-prueba', 'CAJERO').expect(403);
    expect(service.consultarActividad).not.toHaveBeenCalled();
  });
});
