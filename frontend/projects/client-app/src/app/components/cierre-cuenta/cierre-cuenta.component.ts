import { backendOrigin } from '../../backend-origin';
import { Component, inject, signal, computed, OnInit, OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LucideAngularModule } from 'lucide-angular';
import { CarritoService } from '../../services/carrito.service';
import { SocketPublicoService } from '../../services/socket-publico.service';
import { formatearMesaParaBackend } from '../../services/tukuy-ia.service';
import { Subscription } from 'rxjs';

type MetodoPago = 'efectivo' | 'qr' | null;
type CalificacionRapida = 'excelente' | 'regular' | 'a-mejorar' | null;
export type PantallaActual =
  | 'cargando-cuenta'
  | 'sin-cuenta'
  | 'error-cuenta'
  | 'esperando-cuenta'
  | 'cuenta-entregada'
  | 'esperando-confirmacion-caja'
  | 'recibo-digital'
  | 'feedback'
  | 'completado';

@Component({
  selector: 'client-cierre-cuenta',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  templateUrl: './cierre-cuenta.component.html',
  styleUrl: './cierre-cuenta.component.scss',
})
export class CierreCuentaComponent implements OnInit, OnDestroy {
  readonly carritoService = inject(CarritoService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly http = inject(HttpClient);
  private readonly socketPublico = inject(SocketPublicoService);
  private readonly baseUrl = `${backendOrigin()}/api`;

  // Helper para resolver la mesa inicial de manera síncrona
  private static getMesaInicial(): string {
    try {
      const urlParams = new URLSearchParams(window.location.search);
      return urlParams.get('mesa') || localStorage.getItem('tukuypaj_mesa_asignada') || 'M01';
    } catch {
      return 'M01';
    }
  }

  // ── Mesa ──
  mesaNumero = signal<string>(CierreCuentaComponent.getMesaInicial());

  // ── Estado de la Pantalla (Inicializado con persistencia segura en F5) ──
  pantallaActual = signal<PantallaActual>((() => {
    try {
      const mesa = CierreCuentaComponent.getMesaInicial();
      const esperando = localStorage.getItem(`tukuypaj_esperando_caja_${mesa}`) === 'true';
      return esperando ? 'esperando-confirmacion-caja' : 'cargando-cuenta';
    } catch {
      return 'cargando-cuenta';
    }
  })());

  // ── Método de Pago ──
  metodoPago = signal<MetodoPago>((() => {
    try {
      const mesa = CierreCuentaComponent.getMesaInicial();
      const m = localStorage.getItem(`tukuypaj_metodo_pago_${mesa}`);
      return m === 'qr' ? 'qr' : 'efectivo';
    } catch {
      return 'efectivo';
    }
  })());

  // ── Selección Rápida de Efectivo y Cambio ──
  opcionEfectivoSeleccionada = signal<string>((() => {
    try {
      const mesa = CierreCuentaComponent.getMesaInicial();
      return localStorage.getItem(`tukuypaj_paga_con_${mesa}`) ? 'otro' : 'exacto';
    } catch {
      return 'exacto';
    }
  })());

  montoEfectivoPersonalizado = signal<number | null>((() => {
    try {
      const mesa = CierreCuentaComponent.getMesaInicial();
      const v = localStorage.getItem(`tukuypaj_paga_con_${mesa}`);
      return v ? parseFloat(v) || null : null;
    } catch {
      return null;
    }
  })());

  // ── Confirmación ──
  confirmandoPago = signal(false);
  pagoConfirmado = signal(false);
  errorPago = signal<string | null>(null);
  solicitarFactura = signal(false);
  facturaNombre = signal('');
  facturaDocumento = signal('');
  notificacionEnviada = signal(false);
  reciboConfirmado = signal<{ total: number; metodoPago: string; montoRecibido: number; cambio: number; fecha: string | null; nroRecibo: string | null; items: Array<{ nombre: string; cantidad: number; precioUnitario: number }> } | null>(null);
  estadoPagoSinConfirmar = signal(false);

  // ── Calificación (Legacy / Opcional) ──
  estrellas = signal<number>(0);
  calificacionRapida = signal<CalificacionRapida>(null);
  enviandoFeedback = signal(false);

  // ── Suscripciones y Polling de Respaldo ──
  private subs = new Subscription();
  private pollingIntervalId: any = null;

  // ── Fecha Actual Formateada ──
  fechaHoraActual = computed(() => {
    const now = new Date();
    const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
    const dia = now.getDate();
    const mes = meses[now.getMonth()];
    const anio = now.getFullYear();
    const hor = now.getHours().toString().padStart(2, '0');
    const min = now.getMinutes().toString().padStart(2, '0');
    return `${dia} ${mes} ${anio}, ${hor}:${min}`;
  });

  // ── Computed: Pedido y Totales ──
  pedido = computed(() => this.carritoService.ultimoPedido());

  meseroAsignado = computed(() => {
    return (this.pedido() as any)?.meseroAsignadoNombre || 'Personal de Salón';
  });

  subtotal = computed(() => {
    const p = this.pedido();
    if (p && p.total) return p.total;
    const cartTotal = this.carritoService.totalAcumulado();
    if (cartTotal > 0) return cartTotal;
    return 0;
  });

  total = computed(() => this.subtotal());
  totalConPropina = computed(() => this.subtotal());
  propinaMonto = computed(() => 0);
  propinaPorcentaje = signal<number>(0);

  // Monto final con el que pagará en efectivo
  montoPagaConFinal = computed(() => {
    const op = this.opcionEfectivoSeleccionada();
    const tot = this.subtotal();
    if (op === 'exacto') {
      return tot;
    }
    if (op === 'otro') {
      const custom = this.montoEfectivoPersonalizado();
      return custom && custom >= tot ? custom : tot;
    }
    const valorNum = parseFloat(op);
    return !isNaN(valorNum) && valorNum >= tot ? valorNum : tot;
  });

  // Cambio a devolver calculado en tiempo real
  cambioEstimado = computed(() => {
    const pagaCon = this.montoPagaConFinal();
    const tot = this.subtotal();
    return Math.max(0, Math.round((pagaCon - tot) * 100) / 100);
  });

  montoEfectivoValido = computed(() => {
    const total = this.subtotal();
    if (!Number.isFinite(total) || total <= 0 || total > 99999999.99) return false;
    const opcion = this.opcionEfectivoSeleccionada();
    if (opcion === 'exacto') return true;
    const monto = opcion === 'otro' ? this.montoEfectivoPersonalizado() : Number(opcion);
    return monto !== null && Number.isFinite(monto) && monto >= total && monto <= 99999999.99 && Math.abs(Math.round(monto * 100) - monto * 100) < 1e-7;
  });

  // ── Estado de Pasarela SIP / Banco BISA (QR Simple Oficial) ──
  qrSipData = signal<{
    alias: string;
    idQr: string;
    imagenQr: string;
    fechaVencimiento: string;
    bancoDestino: string;
    titular: string;
    monto: number;
    estado: string;
  } | null>(null);
  cargandoQrSip = signal(false);
  errorQrSip = signal<string | null>(null);
  verificandoQrSip = signal(false);
  estadoQrSip = signal<string>('PENDIENTE');

  ngOnInit() {
    // 1. Resolver parámetro de Mesa
    const subRoute = this.route.queryParamMap.subscribe((params) => {
      let mesa = params.get('mesa');
      if (mesa) {
        try { localStorage.setItem('tukuypaj_mesa_asignada', mesa); } catch (e) {}
      } else {
        try { mesa = localStorage.getItem('tukuypaj_mesa_asignada') || 'M01'; } catch (e) { mesa = 'M01'; }
      }
      this.mesaNumero.set(mesa);

      // Verificar si ya estaba en estado de espera en caja persistido en localStorage
      const yaEsperandoEnCaja = localStorage.getItem(`tukuypaj_esperando_caja_${mesa}`) === 'true';
      const metodoGuardado = (localStorage.getItem(`tukuypaj_metodo_pago_${mesa}`) as MetodoPago) || null;
      const pagaConGuardado = localStorage.getItem(`tukuypaj_paga_con_${mesa}`);

      if (metodoGuardado) {
        this.metodoPago.set(metodoGuardado);
      }
      if (pagaConGuardado) {
        this.opcionEfectivoSeleccionada.set(pagaConGuardado);
        this.montoEfectivoPersonalizado.set(parseFloat(pagaConGuardado) || null);
      }

      if (yaEsperandoEnCaja) {
        this.pantallaActual.set('esperando-confirmacion-caja');
      } else {
        this.pantallaActual.set('cargando-cuenta');
      }

      // 2. Solo solicitar automáticamente la cuenta al backend si NO estaba ya esperando en caja
      if (!yaEsperandoEnCaja) {
        this.carritoService.solicitarCuenta(mesa).subscribe({
          next: () => {
            if (this.mesaNumero() === mesa && this.pantallaActual() === 'cargando-cuenta') {
              this.pantallaActual.set('cuenta-entregada');
            }
          },
          error: (err) => {
            if (this.mesaNumero() === mesa) {
              this.pantallaActual.set(err.status === 400 || err.status === 404 ? 'sin-cuenta' : 'error-cuenta');
            }
          },
        });
      }

      // 3. Consultar estado activo persistido en DB
      this.carritoService.consultarPedidoActivoMesa(mesa).subscribe((p) => {
        if (p) {
          const tieneMetodoDB = !!p.metodoPagoPreferido;
          const sigueEsperando = yaEsperandoEnCaja || tieneMetodoDB;

          if (sigueEsperando) {
            if (p.metodoPagoPreferido) {
              const met = p.metodoPagoPreferido.toLowerCase() === 'qr' ? 'qr' : 'efectivo';
              this.metodoPago.set(met);
              if (p.montoPagaCon) {
                this.opcionEfectivoSeleccionada.set('otro');
                this.montoEfectivoPersonalizado.set(Number(p.montoPagaCon));
              }
              try {
                localStorage.setItem(`tukuypaj_esperando_caja_${mesa}`, 'true');
                localStorage.setItem(`tukuypaj_metodo_pago_${mesa}`, met);
                if (p.montoPagaCon) {
                  localStorage.setItem(`tukuypaj_paga_con_${mesa}`, p.montoPagaCon.toString());
                }
              } catch (e) {}
            }
            this.pantallaActual.set('esperando-confirmacion-caja');
          } else if (this.pantallaActual() !== 'cargando-cuenta' && this.pantallaActual() !== 'sin-cuenta' && this.pantallaActual() !== 'error-cuenta') {
            this.pantallaActual.set('cuenta-entregada');
          }
        }
      });
    });
    this.subs.add(subRoute);

    // 4. WebSocket: Escuchar cuando el mesero entrega físicamente la cuenta
    const subCuentaEntregada = this.socketPublico.onCuentaEntregada().subscribe((ev) => {
      const currentMesa = localStorage.getItem('tukuypaj_mesa_asignada') || this.mesaNumero();
      if (formatearMesaParaBackend(ev?.mesaNumero) === formatearMesaParaBackend(currentMesa)) {
        // Solo pasar a cuenta-entregada si no está ya en espera de caja o en recibo
        if (this.pantallaActual() !== 'esperando-confirmacion-caja' && this.pantallaActual() !== 'recibo-digital') {
          this.pantallaActual.set('cuenta-entregada');
        }
      }
    });
    this.subs.add(subCuentaEntregada);

    // 5. WebSocket: Escuchar confirmación oficial de cobro en caja
    const subPago = this.socketPublico.onPagoConfirmado().subscribe((evento) => {
      const currentMesa = localStorage.getItem('tukuypaj_mesa_asignada') || this.mesaNumero();
      if (formatearMesaParaBackend(evento?.mesaNumero) === formatearMesaParaBackend(currentMesa)) {
        const transaccion = evento?.transaccion;
        const total = Number(transaccion?.total);
        const recibido = Number(transaccion?.montoRecibido);
        const cambio = Number(transaccion?.cambio);
        if (!transaccion || !Number.isFinite(total) || total <= 0 || !Number.isFinite(recibido) || !Number.isFinite(cambio) || !Array.isArray(transaccion.items)) {
          this.estadoPagoSinConfirmar.set(true);
          return;
        }
        this.reciboConfirmado.set({ total, montoRecibido: recibido, cambio, metodoPago: transaccion.metodoPago, items: transaccion.items, fecha: transaccion.fecha || null, nroRecibo: transaccion.nroRecibo || null });
        this.estadoPagoSinConfirmar.set(false);
        this.pagoConfirmado.set(true);
        this.detenerPolling();
        this.pantallaActual.set('recibo-digital');
        this.limpiarSesionMesaSegura(false);
      }
    });
    this.subs.add(subPago);

    // 6. WebSocket: Escuchar si el mesero o admin reabrió la comanda
    const subReabierta = this.socketPublico.onComandaReabierta().subscribe((ev) => {
      const currentMesa = localStorage.getItem('tukuypaj_mesa_asignada') || this.mesaNumero();
      if (formatearMesaParaBackend(ev?.mesaNumero) === formatearMesaParaBackend(currentMesa)) {
        this.detenerPolling();
        try {
          localStorage.removeItem(`tukuypaj_esperando_caja_${currentMesa}`);
          localStorage.removeItem(`tukuypaj_metodo_pago_${currentMesa}`);
          localStorage.removeItem(`tukuypaj_paga_con_${currentMesa}`);
        } catch (e) {}
        alert('Tu mesero ha reabierto la comanda. Ya puedes continuar ordenando.');
        this.router.navigate(['/carta'], { queryParams: { mesa: currentMesa } });
      }
    });
    this.subs.add(subReabierta);

    // 7. Polling de Respaldo cada 5 segundos (Respaldo contra desconexión WebSocket)
    this.iniciarPollingRespaldo();
  }

  ngOnDestroy() {
    this.subs.unsubscribe();
    this.detenerPolling();
    this.detenerPollingQrSip();
  }

  private qrPollingIntervalId: ReturnType<typeof setInterval> | null = null;

  private detenerPollingQrSip(): void {
    if (this.qrPollingIntervalId) {
      clearInterval(this.qrPollingIntervalId);
      this.qrPollingIntervalId = null;
    }
  }

  private iniciarPollingQrSip(): void {
    this.detenerPollingQrSip();
    this.qrPollingIntervalId = setInterval(() => {
      if (
        this.metodoPago() !== 'qr' ||
        this.pantallaActual() !== 'cuenta-entregada' ||
        !['PENDIENTE', 'DESCONOCIDO'].includes(this.estadoQrSip()) ||
        !this.qrSipData()?.alias
      ) {
        this.detenerPollingQrSip();
        return;
      }
      if (!this.verificandoQrSip()) {
        this.verificarEstadoQrSip(true);
      }
    }, 5000);
  }

  /**
   * Detiene de inmediato el timer de polling si está activo
   */
  private detenerPolling(): void {
    if (this.pollingIntervalId) {
      clearInterval(this.pollingIntervalId);
      this.pollingIntervalId = null;
    }
  }

  /**
   * Polling de respaldo cada 5s por si el comensal sufre pérdida temporal de WebSocket
   */
  private iniciarPollingRespaldo() {
    this.pollingIntervalId = setInterval(() => {
      const currentMesa = localStorage.getItem('tukuypaj_mesa_asignada') || this.mesaNumero();
      if (!currentMesa) return;

      // Si ya está en recibo, feedback o completado, detener el polling de inmediato
      const st = this.pantallaActual();
      if (st === 'recibo-digital' || st === 'feedback' || st === 'completado') {
        this.detenerPolling();
        return;
      }

      const mesaBackend = formatearMesaParaBackend(currentMesa);
      this.http.get<any>(`${this.baseUrl}/pedidos/publica/mesa/${mesaBackend}/activo`).subscribe({
        next: (res) => {
          // Extraer pedido correctamente tolerando envoltorio de NestJS { success: true, data: { pedidoActivo } }
          const p = res?.data?.pedidoActivo ?? res?.pedidoActivo ?? (res?.id ? res : null);
          if (!p) {
            // El pedido ya no existe como activo en el backend.
            // OJO CRUCIAL: Solo darlo por pagado si el comensal YA NOTIFICÓ su método de pago y estaba esperando en caja.
            // Si sigue en 'cuenta-entregada' eligiendo billete, NO pasar a recibo digital!
            if (st === 'esperando-confirmacion-caja') this.estadoPagoSinConfirmar.set(true);
            return;
          }
          this.estadoPagoSinConfirmar.set(false);

          // Si el mesero reabrió la comanda desde su panel operativo:
          if (!p.cuentaSolicitada && !p.cuentaEntregada && p.estado !== 'POR_COBRAR') {
            this.detenerPolling();
            alert('Tu mesero ha reabierto la comanda. Ya puedes continuar ordenando.');
            this.router.navigate(['/carta'], { queryParams: { mesa: currentMesa } });
            return;
          }

          if (st === 'esperando-cuenta') {
            this.pantallaActual.set('cuenta-entregada');
          }
        },
        error: () => {},
      });
    }, 5000);
  }

  // ── Reintentar llamar al mesero ──
  llamarGarzonNuevamente(): void {
    this.carritoService.solicitarCuenta(this.mesaNumero()).subscribe({
      next: () => alert('Aviso reenviado a tu mesero asignado.'),
    });
  }

  // ── Selección de Propina (eliminada) ──
  seleccionarPropina(porcentaje: number): void {
    // Sin propina
  }

  // ── Selección de Método de Pago ──
  seleccionarMetodo(metodo: MetodoPago): void {
    if (metodo === 'efectivo' && (this.cargandoQrSip() || this.qrSipData())) return;
    this.metodoPago.set(metodo);
    this.errorPago.set(null);
    if (metodo === 'qr') {
      const actual = this.qrSipData();
      const total = Number(this.totalConPropina().toFixed(2));
      if (actual && actual.monto !== total) {
        this.errorQrSip.set('El total de la cuenta cambió. Solicita ayuda al personal antes de pagar.');
        this.detenerPollingQrSip();
      } else if (actual && ['PENDIENTE', 'DESCONOCIDO'].includes(this.estadoQrSip())) {
        this.iniciarPollingQrSip();
      }
    } else {
      this.detenerPollingQrSip();
    }
  }

  generarQrSip(): void {
    if (this.cargandoQrSip() || this.qrSipData()) return;
    const monto = Number(this.totalConPropina().toFixed(2));
    if (monto <= 0) {
      this.errorQrSip.set('El monto de la cuenta debe ser mayor a Bs. 0.00.');
      return;
    }

    this.detenerPollingQrSip();
    this.cargandoQrSip.set(true);
    this.errorQrSip.set(null);
    this.estadoQrSip.set('PENDIENTE');

    this.http
      .post<any>(`${this.baseUrl}/caja/qr/generar`, {
        monto,
        mesaNumero: this.mesaNumero(),
        glosa: `Mesa ${this.mesaNumero()} Tukuypaj`,
      })
      .subscribe({
        next: (res) => {
          const data = res?.data ?? res;
          const estado = (data?.estado || 'PENDIENTE').toUpperCase();
          this.qrSipData.set(data);
          this.estadoQrSip.set(data?.pagado ? 'PAGADO' : estado);
          this.cargandoQrSip.set(false);
          if (data?.pagado || estado === 'PAGADO') {
            this.detenerPollingQrSip();
            this.confirmarPago();
          } else if (estado === 'PENDIENTE' || estado === 'DESCONOCIDO') {
            this.iniciarPollingQrSip();
          }
        },
        error: (err) => {
          this.cargandoQrSip.set(false);
          const msg =
            err?.error?.message ||
            'No se pudo generar el QR oficial en Banco BISA / SIP.';
          this.errorQrSip.set(Array.isArray(msg) ? msg.join(', ') : msg);
        },
      });
  }

  verificarEstadoQrSip(silencioso = false): void {
    const alias = this.qrSipData()?.alias;
    if (!alias) return;

    if (this.verificandoQrSip()) return;
    this.verificandoQrSip.set(true);
    if (!silencioso) {
      this.errorQrSip.set(null);
    }

    this.http.get<any>(`${this.baseUrl}/caja/qr/estado/${encodeURIComponent(alias)}`).subscribe({
      next: (res) => {
        const data = res?.data ?? res;
        const estado = (data?.estadoActual || 'PENDIENTE').toUpperCase();
        this.estadoQrSip.set(data?.pagado ? 'PAGADO' : estado);
        this.verificandoQrSip.set(false);
        this.errorQrSip.set(null);
        if (data?.pagado || estado === 'PAGADO') {
          this.detenerPollingQrSip();
          this.confirmarPago();
        } else if (estado !== 'PENDIENTE') {
          this.detenerPollingQrSip();
        }
      },
      error: (err) => {
        this.verificandoQrSip.set(false);
        if (!silencioso) {
          const msg =
            err?.error?.message || 'No se pudo consultar el estado del pago en el banco.';
          this.errorQrSip.set(Array.isArray(msg) ? msg.join(', ') : msg);
        } else { this.errorQrSip.set('No pudimos consultar el banco. Volveremos a intentarlo automáticamente.'); }
      },
    });
  }

  // ── Selección de Billete con el que paga ──
  seleccionarOpcionEfectivo(opcion: string): void {
    this.opcionEfectivoSeleccionada.set(opcion);
    this.errorPago.set(null);
  }

  onMontoPersonalizadoInput(ev: Event): void {
    const val = parseFloat((ev.target as HTMLInputElement).value);
    this.montoEfectivoPersonalizado.set(!isNaN(val) ? val : null);
    this.errorPago.set(null);
  }

  // ── Confirmar Pago y Notificar al Personal ──
  confirmarPago(): void {
    if (this.metodoPago() === 'qr' && this.estadoQrSip() !== 'PAGADO') {
      this.errorPago.set('El banco aún no confirmó este pago.');
      return;
    }
    if (this.confirmandoPago()) return;
    if (this.solicitarFactura() && (!this.facturaNombre().trim() || !this.facturaDocumento().trim())) {
      this.errorPago.set('Completa el nombre o razón social y el carnet o NIT para solicitar la factura.');
      return;
    }
    if (!this.metodoPago()) {
      this.errorPago.set('Selecciona un método de pago para continuar.');
      return;
    }

    if (this.metodoPago() === 'efectivo' && !this.montoEfectivoValido()) {
      this.errorPago.set('Ingresa un monto igual o mayor al total de tu cuenta.');
      return;
    }
    this.confirmandoPago.set(true);
    this.errorPago.set(null);

    const mesa = this.mesaNumero();
    const metodo = this.metodoPago();
    const factura = { solicitada: this.solicitarFactura(), nombre: this.facturaNombre().trim(), documento: this.facturaDocumento().trim() };

    if (metodo === 'efectivo') {
      const montoPagaCon = this.montoPagaConFinal();
      this.carritoService.notificarPagoEfectivo(mesa, montoPagaCon, factura).subscribe({
        next: () => {
          this.confirmandoPago.set(false);
          this.notificacionEnviada.set(true);
          this.pantallaActual.set('esperando-confirmacion-caja');
          try {
            localStorage.setItem(`tukuypaj_esperando_caja_${mesa}`, 'true');
            localStorage.setItem(`tukuypaj_metodo_pago_${mesa}`, 'efectivo');
            localStorage.setItem(`tukuypaj_paga_con_${mesa}`, montoPagaCon.toString());
          } catch (e) {}
        },
        error: (err) => {
          this.confirmandoPago.set(false);
          const mensaje = err?.error?.message;
          this.errorPago.set(typeof mensaje === 'string' ? mensaje : 'No se pudo enviar el aviso. Intenta de nuevo.');
        },
      });
    } else {
      // Método QR
      this.carritoService.solicitarCuenta(mesa, 'QR', this.totalConPropina(), factura).subscribe({
        next: () => {
          this.confirmandoPago.set(false);
          this.notificacionEnviada.set(true);
          this.pantallaActual.set('esperando-confirmacion-caja');
          try {
            localStorage.setItem(`tukuypaj_esperando_caja_${mesa}`, 'true');
            localStorage.setItem(`tukuypaj_metodo_pago_${mesa}`, 'qr');
          } catch (e) {}
        },
        error: () => {
          this.confirmandoPago.set(false);
          this.errorPago.set('No se pudo notificar el pago QR. Intenta de nuevo.');
        },
      });
    }
  }

  /**
   * Purgado de seguridad: limpia de inmediato carritos, comanda activa,
   * borradores y chats de IA para que ningún tercero o comensal posterior
   * pueda manipular o consultar la comanda de la persona que ya pagó.
   */
  limpiarSesionMesaSegura(limpiarMesaAsignada = false): void {
    this.detenerPolling();
    this.carritoService.limpiarCarrito();

    const mesa = this.mesaNumero();
    const mesaBackend = formatearMesaParaBackend(mesa);

    try {
      localStorage.removeItem(`tukuypaj_pedido_activo_${mesa}`);
      localStorage.removeItem(`tukuypaj_pedido_activo_${mesaBackend}`);
      localStorage.removeItem(`tukuypaj_esperando_caja_${mesa}`);
      localStorage.removeItem(`tukuypaj_esperando_caja_${mesaBackend}`);
      localStorage.removeItem(`tukuypaj_metodo_pago_${mesa}`);
      localStorage.removeItem(`tukuypaj_metodo_pago_${mesaBackend}`);
      localStorage.removeItem(`tukuypaj_paga_con_${mesa}`);
      localStorage.removeItem(`tukuypaj_paga_con_${mesaBackend}`);
      localStorage.removeItem('tukuypaj_carrito');
      localStorage.removeItem(`tukuypaj_comanda_borrador_${mesa}`);
      localStorage.removeItem(`tukuypaj_comanda_borrador_${mesaBackend}`);
      sessionStorage.removeItem(`tukuypaj_chat_sesion_${mesa}`);
      sessionStorage.removeItem(`tukuypaj_chat_sesion_${mesaBackend}`);
      if (limpiarMesaAsignada) {
        localStorage.removeItem('tukuypaj_mesa_asignada');
      }
    } catch (e) {}
  }

  /**
   * Cierra definitivamente la sesión del comensal y muestra pantalla segura de mesa liberada
   */
  finalizarYSalir(): void {
    this.limpiarSesionMesaSegura(false);
    this.pantallaActual.set('completado');

    // Redirigir a la carta limpia tras 3 segundos
    setTimeout(() => {
      this.router.navigate(['/carta'], {
        queryParams: { mesa: this.mesaNumero() },
      });
    }, 3000);
  }

  /**
   * Inicia una nueva atención 100% limpia para un nuevo cliente en la misma mesa
   */
  iniciarNuevaAtencion(): void {
    const mesa = this.mesaNumero();
    this.limpiarSesionMesaSegura(false);
    this.router.navigate(['/carta'], {
      queryParams: { mesa },
    });
  }

  // Alias compatibles con plantillas existentes
  finalizarDirecto(): void {
    this.finalizarYSalir();
  }

  irAFeedback(): void {
    this.iniciarNuevaAtencion();
  }

  // Métodos de calificación preservados por retrocompatibilidad
  seleccionarEstrellas(n: number): void {
    this.estrellas.set(n);
  }

  seleccionarCalificacion(tipo: CalificacionRapida): void {
    this.calificacionRapida.set(tipo);
  }

  enviarFeedback(): void {
    this.enviandoFeedback.set(true);
    setTimeout(() => {
      this.enviandoFeedback.set(false);
      this.finalizarYSalir();
    }, 600);
  }
}
