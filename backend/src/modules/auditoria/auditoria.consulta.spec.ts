import { BadRequestException } from '@nestjs/common';
import { AuditoriaService } from './auditoria.service';

describe('Consulta de actividad', () => {
  it('filtra en la base por tipo, texto y fechas de Bolivia antes de paginar', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    const service = new AuditoriaService({ auditoriaEvento: { findMany } } as any);
    const result = await service.consultarActividad({ tipo: 'COBRO_CAJA', buscar: 'Carlos', desde: '2026-12-15', hasta: '2026-12-16' });
    const consulta = findMany.mock.calls[0][0];
    expect(consulta.where.tipoEvento).toBe('COBRO_CAJA');
    expect(consulta.where.OR).toEqual(expect.arrayContaining([{ usuarioNombre: { contains: 'Carlos', mode: 'insensitive' } }]));
    expect(consulta.where.createdAt).toEqual({ gte: new Date('2026-12-15T04:00:00Z'), lt: new Date('2026-12-17T04:00:00Z') });
    expect(consulta.take).toBe(31);
    expect(result).toEqual({ eventos: [], siguienteCursor: null });
  });

  it('devuelve 30 eventos y un cursor para continuar sin saltar el siguiente', async () => {
    const eventos = Array.from({ length: 31 }, (_, i) => ({ id: `evento-${i}` }));
    const findMany = jest.fn().mockResolvedValue(eventos);
    const service = new AuditoriaService({ auditoriaEvento: { findMany } } as any);
    const result = await service.consultarActividad({});
    expect(result.eventos).toHaveLength(30);
    expect(result.siguienteCursor).toBe('evento-29');
  });

  it('rechaza períodos incompletos o excesivos y cursores inválidos', async () => {
    const service = new AuditoriaService({} as any);
    await expect(service.consultarActividad({ desde: '2026-12-15' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.consultarActividad({ desde: '2026-01-01', hasta: '2026-05-01' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.consultarActividad({ cursor: 'cursor-falso' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
