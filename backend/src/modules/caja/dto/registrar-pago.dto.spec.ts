import { validate } from 'class-validator';
import { MetodoPagoDto, RegistrarPagoDto } from './registrar-pago.dto';

describe('Validación del monto recibido', () => {
  it.each([NaN, Infinity, -1, 10.001, 100000000])('rechaza el monto inválido %s', async (monto) => {
    const dto = Object.assign(new RegistrarPagoDto(), { pedidoId: '1a8b9a08-4a56-4f23-b52e-5a83b6dcb31a', metodoPago: MetodoPagoDto.EFECTIVO, montoRecibido: monto });
    const errores = await validate(dto);
    expect(errores.some(e => e.property === 'montoRecibido')).toBe(true);
  });

  it('acepta importes con dos decimales', async () => {
    const dto = Object.assign(new RegistrarPagoDto(), { pedidoId: '1a8b9a08-4a56-4f23-b52e-5a83b6dcb31a', metodoPago: MetodoPagoDto.EFECTIVO, montoRecibido: 300.25 });
    expect(await validate(dto)).toHaveLength(0);
  });
});
