import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { signal } from '@angular/core';
import { AuthService } from '../../core/services/auth.service';
import { SocketService } from '../../core/services/socket.service';
import { ComandaDrawerComponent } from './comanda-drawer.component';

describe('ComandaDrawerComponent: solicitud de pago', () => {
  let component: ComandaDrawerComponent;
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(),
      { provide: AuthService, useValue: { userRole: signal('ADMIN'), currentUserSignal: signal(null) } },
      { provide: SocketService, useValue: {} },
    ] });
    component = TestBed.runInInjectionContext(() => new ComandaDrawerComponent());
  });
  it('no muestra un cobro anterior cuando la mesa esta libre', () => {
    component.mesa = { id: 1, numero: 'M01', capacidad: 4, estado: 'LIBRE' };
    component.llamadaActiva = { motivo: 'Pago por QR', timestamp: new Date().toISOString() };
    expect(component.esSolicitudPago()).toBeFalse();
    component.mesa = { ...component.mesa, estado: 'POR_COBRAR' };
    expect(component.esSolicitudPago()).toBeTrue();
    component.mesa = { ...component.mesa, estado: 'OCUPADA' };
    expect(component.esSolicitudPago()).toBeFalse();
  });

  it('suma todas las presentaciones al comprobar el stock disponible', () => {
    const plato = { id: 'p1', nombre: 'Pique', controlarStock: true, stockActual: 2, variantes: [] } as any;
    component.platosSignal.set([plato]);
    component.comandaItems.set([
      { platoId: 'p1', varianteId: 'v1', nombre: 'Pique medio', precio: 10, cantidad: 1 },
      { platoId: 'p1', varianteId: 'v2', nombre: 'Pique entero', precio: 20, cantidad: 1 },
    ] as any);
    component.incrementarCantidad(component.comandaItems()[0]);
    expect(component.getPlatoDraftQty('p1')).toBe(2);
    expect(component.errorMessage()).toContain('Solo quedan 2');
  });
});
