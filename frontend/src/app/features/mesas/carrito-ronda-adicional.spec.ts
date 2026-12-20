import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { EMPTY, Subject } from 'rxjs';
import { CarritoService } from '../../../../projects/client-app/src/app/services/carrito.service';
import { SocketPublicoService } from '../../../../projects/client-app/src/app/services/socket-publico.service';

describe('Carta digital: ronda adicional', () => {
  let carrito: CarritoService;
  let http: HttpTestingController;
  let stock: Subject<any>;
  const anterior = { id: 'p1', codigo: 'CMD-P1', mesaNumero: 'M01', items: [], total: 80, horaRecibido: '', horaCocina: '' };
  const nuevo = { platoId: 'cascada', nombre: 'Cascada', precioUnitario: 20, cantidad: 2, notas: '' };

  beforeEach(() => {
    stock = new Subject<any>();
    localStorage.removeItem('tukuypaj_carrito');
    localStorage.removeItem('tukuypaj_pedido_activo_M01');
    TestBed.configureTestingModule({ providers: [
      provideHttpClient(), provideHttpClientTesting(),
      { provide: SocketPublicoService, useValue: {
        onMeseroAtendido: () => EMPTY, onEstadoPedidoActualizado: () => EMPTY,
        onEstadoItemActualizado: () => EMPTY, onPagoConfirmado: () => EMPTY, onStockActualizado: () => stock,
      } },
    ] });
    carrito = TestBed.inject(CarritoService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => { http.verify(); localStorage.removeItem('tukuypaj_carrito'); localStorage.removeItem('tukuypaj_pedido_activo_M01'); });

  it('mantiene visible la selección pendiente al sincronizar el pedido activo', () => {
    carrito.items.set([nuevo]);
    carrito.pedidoConfirmado.set(false);
    carrito.consultarPedidoActivoMesa('M01').subscribe();
    http.expectOne(req => req.url.endsWith('/publica/mesa/M01/activo')).flush({ pedidoActivo: anterior });
    expect(carrito.items()).toEqual([nuevo]);
    expect(carrito.pedidoConfirmado()).toBeFalse();
    expect(carrito.ultimoPedido()?.total).toBe(80);
  });

  it('envía solo la ronda nueva y actualiza el total consolidado desde el servidor', () => {
    carrito.ultimoPedido.set(anterior);
    carrito.items.set([nuevo]);
    carrito.enviarPedido('M01').subscribe();
    const envio = http.expectOne(req => req.url.endsWith('/publica/confirmar'));
    expect(envio.request.body.items.length).toBe(1);
    expect(envio.request.body.items[0].cantidad).toBe(2);
    envio.flush({});
    http.expectOne(req => req.url.endsWith('/publica/mesa/M01/activo')).flush({ pedidoActivo: { ...anterior, items: [nuevo], total: 120 } });
    expect(carrito.items().length).toBe(0);
    expect(carrito.ultimoPedido()?.total).toBe(120);
  });

  it('no avisa que se retiró la última porción cuando el envío se confirma', () => {
    carrito.items.set([nuevo]);
    carrito.enviarPedido('M01').subscribe();
    const envio = http.expectOne(req => req.url.endsWith('/publica/confirmar'));
    stock.next({ platoId: 'cascada', stockActual: 0 });
    expect(carrito.items().length).toBe(1);
    envio.flush({});
    http.expectOne(req => req.url.endsWith('/publica/mesa/M01/activo')).flush({ pedidoActivo: { ...anterior, items: [nuevo], total: 40 } });
    expect(carrito.error()).toBeNull();
    expect(carrito.ultimoPedido()?.items).toEqual([nuevo]);
  });

  it('si falla el envío aplica el stock y explica que solo afecta la selección pendiente', () => {
    carrito.items.set([nuevo]);
    carrito.enviarPedido('M01').subscribe({ error: () => {} });
    const envio = http.expectOne(req => req.url.endsWith('/publica/confirmar'));
    stock.next({ platoId: 'cascada', stockActual: 0 });
    envio.flush({ message: 'Sin stock' }, { status: 400, statusText: 'Bad Request' });
    expect(carrito.items().length).toBe(0);
    expect(carrito.error()).toContain('selección pendiente');
    expect(carrito.error()).toContain('ya enviados no cambian');
  });
});
