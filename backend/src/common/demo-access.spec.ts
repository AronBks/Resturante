import { demoAccessAllowed, demoCookieValue } from './demo-access';

describe('Acceso a la demostración', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('no modifica el comportamiento local cuando el modo demo está desactivado', () => {
    delete process.env.DEMO_MODE;
    expect(demoAccessAllowed()).toBe(true);
  });

  it('requiere credenciales válidas también para conexiones en tiempo real', () => {
    process.env.DEMO_MODE = 'true';
    process.env.DEMO_ACCESS_USER = 'equipo';
    process.env.DEMO_ACCESS_PASSWORD = 'clave-de-prueba';
    expect(demoAccessAllowed()).toBe(false);
    expect(demoAccessAllowed('Basic ' + Buffer.from('equipo:incorrecta').toString('base64'))).toBe(false);
    expect(demoAccessAllowed('Basic ' + Buffer.from('equipo:clave-de-prueba').toString('base64'))).toBe(true);
    expect(demoAccessAllowed('Bearer token-de-usuario', 'tukuy_demo=' + demoCookieValue())).toBe(true);
  });
});
