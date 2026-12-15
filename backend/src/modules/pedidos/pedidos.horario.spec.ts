import { BadRequestException } from '@nestjs/common';
import { PedidosService } from './pedidos.service';

describe('Horario de servicio de productos', () => {
  const service = new PedidosService({} as any, {} as any, {} as any, {} as any);
  afterEach(() => jest.useRealTimers());

  it('rechaza un producto fuera del horario de Bolivia', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T18:01:00Z'));
    expect(() => (service as any).validarHorarioPlato({ nombre: 'Caldo', horaInicio: '09:00', horaFin: '13:00' })).toThrow(BadRequestException);
  });

  it('permite un producto dentro de su horario', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-15T16:00:00Z'));
    expect(() => (service as any).validarHorarioPlato({ nombre: 'Caldo', horaInicio: '09:00', horaFin: '13:00' })).not.toThrow();
  });
});
