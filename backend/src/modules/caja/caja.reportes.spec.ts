import { CajaService } from './caja.service';

describe('Reportes de caja', () => {
  it('exige declarar el fondo inicial y permite un fondo cero explícito', async () => {
    const tx = { $executeRaw: jest.fn(), caja: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'c1', montoApertura: 0, usuario: { nombre: 'Ana' }, estado: 'ABIERTA' }) }, usuario: { findUnique: jest.fn().mockResolvedValue({ nombre: 'Ana', rol: 'CAJERO' }) }, auditoriaEvento: { create: jest.fn() } };
    const servicio = new CajaService({ $transaction: jest.fn(fn => fn(tx)) } as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(servicio.abrirCaja('cajero', undefined as any)).rejects.toThrow();
    await expect(servicio.abrirCaja('cajero', 1.001)).rejects.toThrow();
    await expect(servicio.abrirCaja('cajero', 0)).resolves.toEqual(expect.objectContaining({ montoApertura: 0 }));
  });
  it('consulta fechas de Bolivia y suma los cobros por método', async () => {
    const findMany = jest.fn().mockResolvedValue([
      { pedidoId: 'p1', monto: 80, metodoPago: 'EFECTIVO', createdAt: new Date('2026-12-15T05:00:00Z'), pedido: { createdAt: new Date('2026-12-15T04:30:00Z'), detalles: [{ cantidad: 2, plato: { id: 'a', nombre: 'Pique' } }] } },
      { pedidoId: 'p2', monto: 20, metodoPago: 'QR', createdAt: new Date('2026-12-15T06:00:00Z'), pedido: { createdAt: new Date('2026-12-15T05:00:00Z'), detalles: [{ cantidad: 1, plato: { id: 'a', nombre: 'Pique' } }] } },
    ]);
    const detallePedido = { findMany: jest.fn().mockResolvedValue([
      { createdAt: new Date('2026-12-15T04:00:00Z'), listoAt: new Date('2026-12-15T04:20:00Z') },
    ]) };
    const servicio = new CajaService({ transaccion: { findMany }, detallePedido } as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const reporte = await servicio.reporteVentas('2026-12-15', '2026-12-16');
    expect(reporte).toEqual(expect.objectContaining({ total: 100, cantidad: 2 }));
    expect(reporte.tiempoPromedioHastaCobroMin).toBe(45);
    expect(reporte.masPedidos).toEqual([{ nombre: 'Pique', cantidad: 3 }]);
    expect(reporte).toEqual(expect.objectContaining({ tiempoPromedioHastaListoMin: 20, itemsConTiempo: 1 }));
    expect(findMany.mock.calls[0][0].where.createdAt).toEqual({ gte: new Date('2026-12-15T04:00:00Z'), lt: new Date('2026-12-17T04:00:00Z') });
  });

  it('rechaza fechas inexistentes o rangos mayores a 93 días', async () => {
    const servicio = new CajaService({} as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    await expect(servicio.reporteVentas('2026-02-30', '2026-03-01')).rejects.toThrow();
    await expect(servicio.reporteVentas('2026-01-01', '2026-05-01')).rejects.toThrow();
  });

  it('recupera salidas y diferencia desde el cierre registrado y no inventa datos ausentes', async () => {
    const cajas = [
      { id: 'c1', apertura: new Date('2026-12-15T10:00:00Z'), montoApertura: 50, montoCierre: 120, totalVentas: 100, totalEfectivo: 100, totalQr: 0, totalTarjeta: 0, usuario: { nombre: 'Ana' }, _count: { transacciones: 1 } },
      { id: 'c2', apertura: new Date('2026-12-14T10:00:00Z'), montoApertura: 0, montoCierre: null, totalVentas: 0, totalEfectivo: 0, totalQr: 0, totalTarjeta: 0, usuario: { nombre: 'Ana' }, _count: { transacciones: 0 } },
    ];
    const prisma = { caja: { findMany: jest.fn().mockResolvedValue(cajas) }, auditoriaEvento: { findMany: jest.fn().mockResolvedValue([{ metadata: { cajaId: 'c1', totalEgresos: 30, balanceEsperado: 120, diferencia: 0 }, usuarioNombre: 'Administrador' }]) } };
    const servicio = new CajaService(prisma as any, {} as any, {} as any, {} as any, {} as any, {} as any);
    const resultado = await servicio.obtenerHistorialCajas();
    expect(resultado[0]).toEqual(expect.objectContaining({ totalEgresos: 30, balanceEsperado: 120, diferencia: 0, cerradoPor: 'Administrador' }));
    expect(resultado[1]).toEqual(expect.objectContaining({ auditoriaDisponible: false, diferencia: null, montoCierre: null }));
  });

  it('registra el cierre con salidas y el usuario que lo realizó', async () => {
    const caja = { id: 'c1', estado: 'ABIERTA', montoApertura: 50, totalEfectivo: 100, totalQr: 0, totalTarjeta: 0, totalVentas: 100, usuarioId: 'cajero' };
    const tx = {
      $executeRaw: jest.fn(),
      caja: { findUnique: jest.fn().mockResolvedValue(caja), update: jest.fn().mockResolvedValue({ ...caja, estado: 'CERRADA', montoCierre: 120, usuario: { nombre: 'Cajera', rol: 'CAJERO' }, _count: { transacciones: 1 } }) },
      usuario: { findUnique: jest.fn().mockResolvedValue({ id: 'admin', nombre: 'Administradora', rol: 'ADMIN' }) },
      auditoriaEvento: { findMany: jest.fn().mockResolvedValue([{ metadata: { monto: 30 } }]), create: jest.fn() },
    };
    const gateway = { broadcastCajaCerrada: jest.fn() };
    const servicio = new CajaService({ $transaction: jest.fn(fn => fn(tx)) } as any, gateway as any, {} as any, {} as any, {} as any, {} as any);
    const cierre = await servicio.cerrarCaja('c1', 120, undefined, 'admin');
    expect(cierre).toEqual(expect.objectContaining({ totalEgresos: 30, balanceEsperado: 120, diferencia: 0 }));
    expect(tx.auditoriaEvento.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ usuarioId: 'admin', usuarioNombre: 'Administradora' }) }));
    expect(gateway.broadcastCajaCerrada).toHaveBeenCalledWith(cierre);
  });

  it('calcula el arqueo con centavos sin crear una diferencia por redondeo', async () => {
    const caja = { id: 'c1', estado: 'ABIERTA', montoApertura: 0.1, totalEfectivo: 0.2, totalQr: 0, totalTarjeta: 0, totalVentas: 0.2, usuarioId: 'cajero' };
    const tx = {
      $executeRaw: jest.fn(),
      caja: { findUnique: jest.fn().mockResolvedValue(caja), update: jest.fn().mockResolvedValue({ ...caja, estado: 'CERRADA', montoCierre: 0.2, usuario: { nombre: 'Cajera', rol: 'CAJERO' }, _count: { transacciones: 1 } }) },
      usuario: { findUnique: jest.fn().mockResolvedValue({ id: 'cajero', nombre: 'Cajera', rol: 'CAJERO' }) },
      auditoriaEvento: { findMany: jest.fn().mockResolvedValue([{ metadata: { monto: 0.1 } }]), create: jest.fn() },
    };
    const servicio = new CajaService({ $transaction: jest.fn(fn => fn(tx)) } as any, { broadcastCajaCerrada: jest.fn() } as any, {} as any, {} as any, {} as any, {} as any);
    const cierre = await servicio.cerrarCaja('c1', 0.2, undefined, 'cajero');
    expect(cierre).toEqual(expect.objectContaining({ totalEgresos: 0.1, balanceEsperado: 0.2, diferencia: 0 }));
  });
});
