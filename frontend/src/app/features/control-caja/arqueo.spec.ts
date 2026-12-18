import { TestBed } from '@angular/core/testing';
import { Component, signal } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { SocketService } from '../../core/services/socket.service';
import { AuthService } from '../../core/services/auth.service';
import { ControlCajaComponent, interpretarMonto, turnoDeDiaAnterior } from './control-caja.component';

@Component({ standalone: true, template: '<input type="text" [value]="control.montoCierreTexto()" (input)="control.onMontoCierreInput($any($event.target).value)" />' })
class CampoArqueoPrueba { control = TestBed.runInInjectionContext(() => new ControlCajaComponent()); }

describe('Arqueo de caja', () => {
  let component: ControlCajaComponent;
  let http: { post: jasmine.Spy };
  beforeEach(() => {
    http = { post: jasmine.createSpy('post') };
    TestBed.configureTestingModule({ providers: [
      { provide: HttpClient, useValue: http },
      { provide: SocketService, useValue: {} },
      { provide: AuthService, useValue: { currentUserSignal: signal({ rol: 'CAJERO' }) } },
      { provide: ActivatedRoute, useValue: { snapshot: { data: {} } } },
    ] });
    component = TestBed.runInInjectionContext(() => new ControlCajaComponent());
    component.activeCaja.set({ id: 'turno', estado: 'ABIERTA', montoApertura: 10, totalEfectivo: 20, totalEgresos: 0 });
    component.abrirCerrarCajaModal();
  });

  it('no considera un conteo cero hasta que el cajero lo declare', () => {
    component.setModoConteo('calculadora');
    expect(component.montoCierreFisico()).toBeNull();
    component.confirmarCerrarCaja();
    expect(http.post).not.toHaveBeenCalled();
    component.onBilleteInput('b200', '0');
    expect(component.montoCierreFisico()).toBe(0);
  });

  it('limpiar borra el total declarado y evita guardar un desglose distinto', () => {
    component.setModoConteo('calculadora');
    component.ajustarBillete('b100', 1);
    expect(component.montoCierreFisico()).toBe(100);
    component.limpiarCalculadora();
    expect(component.montoCierreFisico()).toBeNull();
    component.confirmarCerrarCaja();
    expect(http.post).not.toHaveBeenCalled();
  });

  it('suma centavos y no acepta cantidades fraccionarias', () => {
    component.setModoConteo('calculadora');
    component.onBilleteInput('m02', '2');
    component.onBilleteInput('m01', '1');
    expect(component.montoCierreFisico()).toBe(0.5);
    component.onBilleteInput('b10', '1.5');
    component.onBilleteInput('m1', '1');
    expect(component.montoCierreFisico()).toBeNull();
    expect(component.cierreError()).toContain('Revisa');
  });

  it('identifica turnos de días anteriores según la fecha de Bolivia', () => {
    const ahora = new Date('2026-12-19T04:05:00Z'); // 19 de diciembre, 00:05 en Bolivia
    expect(turnoDeDiaAnterior('2026-12-19T03:55:00Z', ahora)).toBeTrue();
    expect(turnoDeDiaAnterior('2026-12-19T04:01:00Z', ahora)).toBeFalse();
    expect(turnoDeDiaAnterior('fecha-inválida', ahora)).toBeFalse();
  });

  it('acepta coma o punto sin redondear ni aceptar formatos ambiguos', () => {
    expect(interpretarMonto('50,50')).toBe(50.5);
    expect(interpretarMonto('50.50')).toBe(50.5);
    expect(interpretarMonto(',5')).toBe(0.5);
    for (const invalido of ['', '50,', '50.', '1.234,56', '-1', '2e3', '1,234']) {
      expect(interpretarMonto(invalido)).withContext(invalido).toBeNull();
    }
  });

  it('conserva el texto incompleto y no permite cerrar hasta que sea válido', () => {
    component.onMontoCierreInput('50,');
    expect(component.montoCierreTexto()).toBe('50,');
    expect(component.montoCierreFisico()).toBeNull();
    component.confirmarCerrarCaja();
    expect(http.post).not.toHaveBeenCalled();
    component.onMontoCierreInput('50,50');
    expect(component.montoCierreTexto()).toBe('50,50');
    expect(component.montoCierreFisico()).toBe(50.5);
    expect(component.cierreError()).toBe('');
  });

  it('mantiene el cursor al editar dentro del importe', () => {
    const fixture = TestBed.createComponent(CampoArqueoPrueba);
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('input');
    input.value = '50,50';
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(input.value).toBe('50,50');
    expect(input.selectionStart).toBe(2);
    fixture.destroy();
  });
});
