import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, Router } from '@angular/router';
import { IaComandaComponent } from '../../projects/client-app/src/app/components/ia-comanda/ia-comanda.component';
import { TukuyIaService } from '../../projects/client-app/src/app/services/tukuy-ia.service';
import { CartaPublicaService } from '../../projects/client-app/src/app/services/carta-publica.service';
import { CarritoService } from '../../projects/client-app/src/app/services/carrito.service';
import { SocketPublicoService } from '../../projects/client-app/src/app/services/socket-publico.service';
import { throwError } from 'rxjs';

class VozFalsa {
  static ultima: VozFalsa;
  lang = ''; continuous = false; interimResults = false;
  onresult: ((evento: any) => void) | null = null;
  onerror: ((evento: any) => void) | null = null;
  onend: (() => void) | null = null;
  start = jasmine.createSpy('start');
  stop = jasmine.createSpy('stop');
  abort = jasmine.createSpy('abort');
  constructor() { VozFalsa.ultima = this; }
}

describe('Dictado de Tukuy IA', () => {
  let componente: IaComandaComponent;
  let original: PropertyDescriptor | undefined;
  beforeEach(() => {
    original = Object.getOwnPropertyDescriptor(window, 'SpeechRecognition');
    Object.defineProperty(window, 'SpeechRecognition', { configurable: true, value: VozFalsa });
    TestBed.configureTestingModule({ providers: [
      { provide: ActivatedRoute, useValue: {} }, { provide: Router, useValue: {} },
      { provide: TukuyIaService, useValue: {} }, { provide: CartaPublicaService, useValue: {} },
      { provide: CarritoService, useValue: {} }, { provide: SocketPublicoService, useValue: {} },
    ] });
    componente = TestBed.runInInjectionContext(() => new IaComandaComponent());
  });
  afterEach(() => {
    componente.ngOnDestroy();
    if (original) Object.defineProperty(window, 'SpeechRecognition', original);
    else delete (window as any).SpeechRecognition;
  });

  it('conserva el borrador, añade solo texto final y espera revisión', () => {
    componente.inputTexto.set('Quisiera');
    componente.alternarVoz();
    const voz = VozFalsa.ultima;
    expect(voz.lang).toBe('es-BO');
    voz.onresult!({ resultIndex: 0, results: [{ 0: { transcript: 'dos Fanta' }, isFinal: true }, { 0: { transcript: 'de tres litros' }, isFinal: false }] });
    expect(componente.inputTexto()).toBe('Quisiera dos Fanta');
    expect(componente.vozTemporal()).toBe('de tres litros');
    voz.onend!();
    expect(componente.escuchando()).toBeFalse();
    expect(componente.avisoVoz()).toContain('Revisa');
    expect(componente.mensajes()).toEqual([]);
  });

  it('permite terminar el dictado y libera el micrófono al salir', () => {
    componente.alternarVoz();
    const voz = VozFalsa.ultima;
    componente.alternarVoz();
    expect(voz.stop).toHaveBeenCalled();
    componente.ngOnDestroy();
    expect(voz.abort).toHaveBeenCalled();
  });

  it('explica el permiso denegado sin borrar el texto escrito', () => {
    componente.inputTexto.set('Mi pedido');
    componente.alternarVoz();
    const voz = VozFalsa.ultima;
    voz.onerror!({ error: 'not-allowed' });
    voz.onend!();
    expect(componente.avisoVoz()).toContain('permiso');
    expect(componente.inputTexto()).toBe('Mi pedido');
  });

  it('libera el dictado ante un error de red y permite volver a intentarlo', () => {
    componente.inputTexto.set('Quiero');
    componente.alternarVoz();
    const primera = VozFalsa.ultima;
    primera.onerror!({ error: 'network' });
    expect(componente.escuchando()).toBeFalse();
    expect(componente.inputTexto()).toBe('Quiero');
    expect(primera.abort).toHaveBeenCalled();
    componente.alternarVoz();
    expect(VozFalsa.ultima).not.toBe(primera);
    expect(VozFalsa.ultima.start).toHaveBeenCalled();
  });

  it('desbloquea el chat si el servicio no termina de responder', () => {
    jasmine.clock().install();
    try {
      componente.alternarVoz();
      const voz = VozFalsa.ultima;
      jasmine.clock().tick(30000);
      expect(voz.abort).toHaveBeenCalled();
      expect(componente.escuchando()).toBeFalse();
      expect(componente.avisoVoz()).toContain('tardó demasiado');
    } finally { jasmine.clock().uninstall(); }
  });

  it('cierra los avisos en el tiempo indicado sin que uno anterior borre el nuevo', () => {
    jasmine.clock().install();
    try {
      componente.mostrarAviso('Primer aviso', 3000);
      jasmine.clock().tick(2000);
      componente.mostrarAviso('Huari se agotó', 7000, true);
      jasmine.clock().tick(1000);
      expect(componente.toastMensaje()).toBe('Huari se agotó');
      expect(componente.toastAdvertencia()).toBeTrue();
      jasmine.clock().tick(6000);
      expect(componente.toastMensaje()).toBe('');
    } finally { jasmine.clock().uninstall(); }
  });

  it('orienta para pedir la cuenta sin afirmar que se envió una solicitud', () => {
    componente.inputTexto.set('quiero pedir la cuenta');
    componente.enviarMensaje();
    expect(componente.mensajes().at(-1)?.texto).toContain('toca el botón');
    expect(componente.accionChat()?.tipo).toBe('cuenta');
    expect(componente.cargando()).toBeFalse();
  });

  it('ofrece avisar al mesero y no confirma el aviso si el servidor falla', () => {
    const carrito = TestBed.inject(CarritoService) as any;
    carrito.llamarMesero = jasmine.createSpy().and.returnValue(throwError(() => new Error('sin conexión')));
    componente.inputTexto.set('va a venir el mesero?');
    componente.enviarMensaje();
    expect(componente.accionChat()?.tipo).toBe('mesero');
    expect(carrito.llamarMesero).not.toHaveBeenCalled();
    componente.llamarMeseroDesdeChat();
    expect(componente.toastMensaje()).toContain('No se pudo avisar');
    expect(componente.meseroLlamado()).toBeFalse();
  });
});
