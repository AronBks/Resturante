import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';

export interface RegistrarAuditoriaDto {
  tipoEvento: string;
  mesaId?: number;
  mesaNumero?: string;
  usuarioId?: string;
  usuarioNombre?: string;
  rolUsuario?: string;
  meseroResponsableNombre?: string;
  canalOrigen?: 'MESERO_POS' | 'IA_DON_BETO' | 'CLIENTE_DIGITAL';
  descripcion: string;
  metadata?: any;
}

@Injectable()
export class AuditoriaService {
  private readonly logger = new Logger(AuditoriaService.name);

  constructor(private readonly prisma: PrismaService) {}

  async consultarActividad(filtros: { tipo?: string; buscar?: string; desde?: string; hasta?: string; cursor?: string }) {
    const { tipo, desde, hasta, cursor } = filtros;
    const buscar = filtros.buscar?.trim();
    if ((tipo && (tipo.length > 50 || !/^[A-Z_]+$/.test(tipo))) || (buscar && buscar.length > 120)) {
      throw new BadRequestException('Los filtros de actividad no son válidos.');
    }
    if (cursor && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cursor)) {
      throw new BadRequestException('El identificador de página no es válido.');
    }
    const where: Prisma.AuditoriaEventoWhereInput = {};
    if (tipo) where.tipoEvento = tipo;
    if (buscar) where.OR = [
      { descripcion: { contains: buscar, mode: 'insensitive' } },
      { usuarioNombre: { contains: buscar, mode: 'insensitive' } },
      { meseroResponsableNombre: { contains: buscar, mode: 'insensitive' } },
      { mesaNumero: { contains: buscar, mode: 'insensitive' } },
      { tipoEvento: { contains: buscar, mode: 'insensitive' } },
    ];
    if (desde || hasta) {
      const patron = /^\d{4}-\d{2}-\d{2}$/;
      if (!desde || !hasta || !patron.test(desde) || !patron.test(hasta)) throw new BadRequestException('Selecciona ambas fechas del período.');
      const inicio = new Date(`${desde}T00:00:00-04:00`);
      const fin = new Date(`${hasta}T00:00:00-04:00`);
      const dia = 86400000;
      if (!Number.isFinite(inicio.getTime()) || !Number.isFinite(fin.getTime()) || inicio > fin || fin.getTime() - inicio.getTime() > 92 * dia || inicio.toISOString().slice(0, 10) !== desde || fin.toISOString().slice(0, 10) !== hasta) {
        throw new BadRequestException('Selecciona un rango válido de hasta 93 días.');
      }
      where.createdAt = { gte: inicio, lt: new Date(fin.getTime() + dia) };
    }
    const eventos = await this.prisma.auditoriaEvento.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 31,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: { id: true, tipoEvento: true, descripcion: true, createdAt: true, usuarioNombre: true, meseroResponsableNombre: true, mesaNumero: true, canalOrigen: true },
    });
    const hayMas = eventos.length > 30;
    const resultados = eventos.slice(0, 30);
    return { eventos: resultados, siguienteCursor: hayMas ? resultados[resultados.length - 1].id : null };
  }

  /**
   * Registra un evento inmutable en la bitácora de auditoría operativa.
   */
  async registrarEvento(dto: RegistrarAuditoriaDto) {
    try {
      const evento = await (this.prisma as any).auditoriaEvento.create({
        data: {
          tipoEvento: dto.tipoEvento,
          mesaId: dto.mesaId || null,
          mesaNumero: dto.mesaNumero || null,
          usuarioId: dto.usuarioId || null,
          usuarioNombre: dto.usuarioNombre || null,
          rolUsuario: dto.rolUsuario || null,
          meseroResponsableNombre: dto.meseroResponsableNombre || null,
          canalOrigen: dto.canalOrigen || null,
          descripcion: dto.descripcion,
          metadata: dto.metadata ? dto.metadata : undefined,
        },
      });

      this.logger.log(
        `🛡️ [AUDITORÍA] ${dto.tipoEvento} | Mesa: ${dto.mesaNumero || 'N/A'} | Resp: ${
          dto.meseroResponsableNombre || dto.usuarioNombre || 'Sistema'
        } | ${dto.descripcion}`,
      );

      return evento;
    } catch (error) {
      this.logger.error(`Error al registrar evento de auditoría: ${error.message}`, error.stack);
      return null;
    }
  }

  /**
   * Obtiene la bitácora de auditoría con filtros opcionales.
   */
  async obtenerEventos(filtros?: {
    mesaNumero?: string;
    tipoEvento?: string;
    fechaInicio?: Date;
    limit?: number;
  }) {
    const where: any = {};

    if (filtros?.mesaNumero) {
      where.mesaNumero = filtros.mesaNumero;
    }

    if (filtros?.tipoEvento) {
      where.tipoEvento = filtros.tipoEvento;
    }

    if (filtros?.fechaInicio) {
      where.createdAt = { gte: filtros.fechaInicio };
    }

    return (this.prisma as any).auditoriaEvento.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: filtros?.limit || 100,
    });
  }

  /**
   * Historial de auditoría para una mesa específica (del turno / últimas 24h).
   */
  async obtenerHistorialMesa(mesaNumero: string) {
    const hace24Horas = new Date(Date.now() - 24 * 60 * 60 * 1000);
    return (this.prisma as any).auditoriaEvento.findMany({
      where: {
        mesaNumero,
        createdAt: { gte: hace24Horas },
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}
