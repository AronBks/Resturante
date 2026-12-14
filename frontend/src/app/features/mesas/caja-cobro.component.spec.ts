import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { CajaCobroComponent, PedidoParaCobro } from './caja-cobro.component';

describe('Caja: efectivo recibido', () => {
  let component: CajaCobroComponent;
  const pedido: PedidoParaCobro = { pedidoId: 'p1', mesaNumero: 'M01', meseroNombre: 'Mesero', items: [], subtotal: 80, metodoPagoPreferido: 'EFECTIVO', montoPagaCon: 100 };
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    component = TestBed.runInInjectionContext(() => new CajaCobroComponent());
    component.pedido = pedido;
  });

  it('muestra el monto anunciado sin asumir que ya fue recibido', () => {
    expect(component.pedido?.montoPagaCon).toBe(100);
    expect(component.montoRecibido()).toBeNull();
    expect(component.esMontoSuficiente()).toBeFalse();
  });

  it('valida el efectivo real y calcula el cambio en centavos', () => {
    component.onMontoInput('79');
    expect(component.esMontoSuficiente()).toBeFalse();
    component.onMontoInput('100.25');
    expect(component.esMontoSuficiente()).toBeTrue();
    expect(component.cambioCalculado()).toBe(20.25);
    component.onMontoInput('100.251');
    expect(component.esMontoSuficiente()).toBeFalse();
    component.onMontoInput('');
    expect(component.esMontoSuficiente()).toBeFalse();
  });

  it('requiere confirmar cuando el efectivo recibido difiere del anunciado', () => {
    component.establecerMonto(80);
    expect(component.hayDiferenciaEfectivo()).toBeTrue();
    expect(component.diferenciaValidada()).toBeFalse();
    component.confirmarPago();
    expect(component.isProcessing()).toBeFalse();
    expect(component.errorMsg()).toContain('Confirma el monto');
    component.confirmarDiferencia(true);
    expect(component.diferenciaValidada()).toBeTrue();
    component.establecerMonto(90);
    expect(component.diferenciaValidada()).toBeFalse();
    component.establecerMonto(100);
    expect(component.hayDiferenciaEfectivo()).toBeFalse();
    expect(component.diferenciaValidada()).toBeTrue();
  });

  it('no solicita confirmación cuando no existe un monto anunciado', () => {
    component.pedido = { ...pedido, montoPagaCon: undefined };
    component.establecerMonto(80);
    expect(component.hayDiferenciaEfectivo()).toBeFalse();
  });

  it('no genera un QR automáticamente al abrir caja o seleccionar QR', () => {
    component.pedido = { ...pedido, metodoPagoPreferido: 'QR' };
    component.seleccionarMetodo('QR');
    expect(component.metodoPago()).toBe('QR');
    TestBed.inject(HttpTestingController).expectNone('http://localhost:3000/api/caja/qr/generar');
  });

  it('al verificar un QR pagado espera que caja registre el cobro', () => {
    component.pedido = { ...pedido, metodoPagoPreferido: 'QR' };
    component.qrSipData.set({ alias: 'QR1', idQr: '', imagenQr: '', fechaVencimiento: '', bancoDestino: '', titular: '', monto: 80, estado: 'PENDIENTE' });
    component.verificarEstadoQrSip();
    const http = TestBed.inject(HttpTestingController);
    http.expectOne('http://localhost:3000/api/caja/qr/estado/QR1').flush({ estadoActual: 'PAGADO', pagado: true });
    expect(component.estadoQrSip()).toBe('PAGADO');
    http.expectNone('http://localhost:3000/api/caja/registrar-pago');
  });
});
