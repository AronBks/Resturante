import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting, HttpTestingController } from '@angular/common/http/testing';
import { EMPTY } from 'rxjs';
import { CartaComponent, PlatoAdmin, interpretarPrecioCarta } from './carta.component';
import { AuthService } from '../../core/services/auth.service';
import { SocketService } from '../../core/services/socket.service';
import { UploadLocalService } from '../../core/services/upload-local.service';

describe('Carta de mesero', () => {
  let component: CartaComponent;
  const plato: PlatoAdmin = { id: '1', nombre: 'Plato', precioVenta: 10, disponible: true, categoriaId: 1 };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(),
      provideHttpClientTesting(),
      { provide: AuthService, useValue: { currentUserSignal: signal({ rol: 'MESERO' }) } },
      { provide: SocketService, useValue: { onEvent: () => EMPTY } },
      { provide: UploadLocalService, useValue: { progress: signal(0) } },
    ] });
    component = TestBed.runInInjectionContext(() => new CartaComponent());
  });
  it('muestra la disponibilidad real para productos con y sin control de stock', () => {
    expect(component.isMesero()).toBeTrue();
    expect(component.estadoPlatoMesero(plato)).toBe('Disponible');
    expect(component.estadoPlatoMesero({ ...plato, controlarStock: true, stockActual: 0 })).toBe('Agotado');
    expect(component.estadoPlatoMesero({ ...plato, disponible: false })).toBe('No disponible');
    expect(component.estadoPlatoMesero({ ...plato, disponibleAhora: false } as PlatoAdmin)).toBe('Fuera de horario');
    expect(component.estadoPlatoMesero({ ...plato, variantes: [{ id: 'v', nombre: 'Personal', precio: 10, disponible: false }] })).toBe('Sin porciones');
  });

  it('no marca como agotado un producto sin limite de stock', () => {
    expect(component.isItemAgotado({ ...plato, controlarStock: false, stockActual: null })).toBeFalse();
    expect(component.isItemAgotado({ ...plato, controlarStock: true, stockActual: 0 })).toBeTrue();
    expect(component.isItemAgotado({ ...plato, disponible: false, stockActual: 5 })).toBeTrue();
  });

  it('describe existencias sin confundir cantidad desconocida con cero', () => {
    expect(component.textoStockMesero({ ...plato, controlarStock: false, stockActual: null })).toBe('Cantidad no controlada');
    expect(component.textoStockMesero({ ...plato, controlarStock: true, stockActual: null })).toBe('Cantidad sin registrar');
    expect(component.textoStockMesero({ ...plato, controlarStock: true, stockActual: 0 })).toBe('Sin existencias');
    expect(component.textoStockMesero({ ...plato, controlarStock: true, stockActual: 1 })).toBe('Queda 1 unidad');
    expect(component.textoStockMesero({ ...plato, controlarStock: true, stockActual: 8 })).toBe('En existencia: 8 unidades');
    expect(component.tienePocoStockMesero({ ...plato, controlarStock: true, stockActual: 1, stockMinimo: 0 })).toBeFalse();
  });

  it('actualiza stock sin inventar cambios de configuración ausentes del evento', () => {
    component.categorias.set([{ id: 1, nombre: 'Platos', platos: [{ ...plato, controlarStock: false, stockActual: null, stockMinimo: 2 }] }]);
    component.actualizarPlatoStockLocal('1', 4);
    const actualizado = component.categorias()[0].platos[0];
    expect(actualizado.stockActual).toBe(4);
    expect(actualizado.controlarStock).toBeFalse();
    expect(actualizado.disponible).toBeTrue();
    expect(actualizado.stockMinimo).toBe(2);
  });

  it('no cuenta como stock bajo un producto desactivado', () => {
    expect(component.isItemBajoStock({ ...plato, disponible: false, controlarStock: true, stockActual: 1 })).toBeFalse();
    expect(component.isItemBajoStock({ ...plato, controlarStock: true, stockActual: 1 })).toBeTrue();
  });

  it('acepta precios con coma o punto y rechaza importes incompletos o inválidos', () => {
    expect(interpretarPrecioCarta('15,50')).toBe(15.5);
    expect(interpretarPrecioCarta('15.50')).toBe(15.5);
    for (const valor of ['', '0', '-1', '15,', '1.234', '1,2.3']) {
      expect(interpretarPrecioCarta(valor)).withContext(valor).toBeNull();
    }
  });

  it('guarda los precios editados sin perder los centavos', () => {
    const producto = { ...plato, variantes: [{ id: 'v', nombre: 'Jarra', precio: 15, disponible: true }] };
    component.activarEdicionRapida(producto, new Event('click'));
    component.editingVariantes()[0].precioTexto = '15,50';
    spyOn(component, 'cargarCarta');
    component.guardarEdicion(producto, new Event('click'));
    const req = TestBed.inject(HttpTestingController).expectOne('http://localhost:3000/api/carta/platos/1/datos-precios');
    expect(req.request.body.precioVenta).toBe(15.5);
    expect(req.request.body.variantes).toEqual([{ id: 'v', precio: 15.5 }]);
    req.flush({});
  });

  it('autoriza la gestión de stock únicamente a cocina y administración', () => {
    const usuario = TestBed.inject(AuthService).currentUserSignal;
    for (const rol of ['ADMIN', 'CHEF', 'CAJERO', 'MESERO']) {
      usuario.set({ rol } as any);
      expect(component.canManageStock()).withContext(rol).toBe(rol === 'ADMIN' || rol === 'CHEF');
    }
  });

  it('abre directamente disponibilidad para despacho', () => {
    TestBed.inject(AuthService).currentUserSignal.set({ rol: 'CHEF' } as any);
    spyOn(component, 'cargarCarta');
    component.ngOnInit();
    expect(component.isDespacho()).toBeTrue();
    expect(component.currentView()).toBe('stock');
    expect(component.canManageStock()).toBeTrue();
    component.ngOnDestroy();
  });

  it('conserva productos sin límite y envía únicamente los cambios hechos por cocina', () => {
    TestBed.inject(AuthService).currentUserSignal.set({ rol: 'CHEF', nombre: 'Cocina' } as any);
    component.categorias.set([{ id: 1, nombre: 'Platos', platos: [
      { ...plato, controlarStock: false, stockActual: null },
      { ...plato, id: '2', nombre: 'Otro', controlarStock: true, stockActual: 4 },
    ] }]);
    component.abrirModalApertura();
    expect(component.aperturaItems()[0].stockActual).toBeNull();
    expect(component.cambiosApertura().length).toBe(0);
    component.ajustarPreparacion('2', 1);
    expect(component.cambiosApertura().length).toBe(1);
    spyOn(component, 'cargarCarta');
    component.guardarAperturaMasiva();
    const req = TestBed.inject(HttpTestingController).expectOne('http://localhost:3000/api/carta/stock/bulk');
    expect(req.request.body.items).toEqual([{ platoId: '2', stockActual: 5 }]);
    req.flush({ data: { actualizados: 1, items: [{ id: '2' }] } });
    expect(component.modalAperturaOpen()).toBeFalse();
  });

  it('mantiene abiertos los cambios pendientes cuando el guardado es parcial', () => {
    TestBed.inject(AuthService).currentUserSignal.set({ rol: 'CHEF' } as any);
    component.categorias.set([{ id: 1, nombre: 'Platos', platos: [plato] }]);
    component.abrirModalApertura();
    component.actualizarPreparacion('1', 'stockActual', 3);
    spyOn(component, 'cargarCarta');
    component.guardarAperturaMasiva();
    TestBed.inject(HttpTestingController).expectOne('http://localhost:3000/api/carta/stock/bulk')
      .flush({ data: { actualizados: 0, items: [] } });
    expect(component.modalAperturaOpen()).toBeTrue();
    expect(component.errorApertura()).toContain('0 de 1');
    expect(component.cambiosApertura().length).toBe(1);
  });
});
