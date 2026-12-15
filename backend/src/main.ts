import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { ValidationPipe, Logger } from '@nestjs/common';
import { join } from 'path';
import { existsSync } from 'fs';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './common/filters/http-exception.filter';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { demoAccessAllowed, demoCookieValue } from './common/demo-access';
import { static as serveStatic, Request, Response, NextFunction } from 'express';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  const logger = new Logger('SGGI-Bootstrap');

  if (process.env.DEMO_MODE === 'true') {
    if (!process.env.DEMO_ACCESS_USER || (process.env.DEMO_ACCESS_PASSWORD || '').length < 12 || (process.env.DEMO_SEED_PASSWORD || '').length < 12) {
      throw new Error('Faltan credenciales del entorno de demostración.');
    }
    app.use((req: Request, res: Response, next: NextFunction) => {
      if (!demoAccessAllowed(req.headers.authorization, req.headers.cookie)) {
        res.setHeader('WWW-Authenticate', 'Basic realm="Tukuypaj Pruebas", charset="UTF-8"');
        res.status(401).send('Acceso a la demostración requerido.');
        return;
      }
      if (req.headers.authorization?.startsWith('Basic ')) {
        res.cookie('tukuy_demo', demoCookieValue(), { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', path: '/' });
      }
      next();
    });
    const frontendDir = join(process.cwd(), '..', 'frontend', 'dist');
    app.use('/tukuy-config.js', (_req: Request, res: Response) => {
      res.type('application/javascript').send('window.__TUKUY_API_ORIGIN__ = window.location.origin;');
    });
    for (const [route, directory] of [['/panel', 'frontend'], ['/cliente', 'client-app']]) {
      const dist = join(frontendDir, directory, 'browser');
      app.use(route, serveStatic(dist));
      app.use(route, (req: Request, res: Response, next: NextFunction) => {
        if (req.method !== 'GET' || req.path.includes('.')) return next();
        res.sendFile(join(dist, 'index.html'));
      });
    }
  }

  // Servir imágenes locales de platos sin depender de Internet
  const publicDir = existsSync(join(process.cwd(), 'public', 'platos'))
    ? join(process.cwd(), 'public')
    : join(process.cwd(), 'backend', 'public');
  app.useStaticAssets(publicDir, { prefix: '/public' });

  // Prefijo global para la API
  app.setGlobalPrefix('api');

  // CORS para ambos portales del frontend Angular
  app.enableCors({
    origin: [
      'http://localhost:4200',  // admin-app (Portal Administrativo)
      'http://127.0.0.1:4200',
      'http://localhost:4201',  // client-app (Menú Digital Público)
      'http://127.0.0.1:4201',
      'http://localhost:4300',
      'http://127.0.0.1:4300',
      ...(process.env.FRONTEND_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
    ],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
  });

  // Pipes globales: validación automática de DTOs
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  // Filtro global de excepciones
  app.useGlobalFilters(new GlobalExceptionFilter());

  // Interceptor global de respuesta
  app.useGlobalInterceptors(new TransformInterceptor());

  const port = process.env.PORT || process.env.BACKEND_PORT || 3000;
  await app.listen(port);

  logger.log(`🚀 SGGI Backend corriendo en http://localhost:${port}/api`);
  logger.log(`📊 Entorno: ${process.env.NODE_ENV || 'development'}`);
}

bootstrap();
