import { backendOrigin } from '../../backend-origin';
import {
  Component,
  Input,
  Output,
  EventEmitter,
  inject,
  signal,
  computed,
  ViewEncapsulation,
  OnDestroy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';

export interface PedidoParaCobro {
  pedidoId: string;
  mesaNumero: string;
  meseroNombre: string;
  items: { nombre: string; precio: number; cantidad: number; notas: string }[];
  subtotal: number;
  metodoPagoPreferido?: string;
  montoPagaCon?: number;
  facturaSolicitada?: boolean;
  facturaNombre?: string;
  facturaDocumento?: string;
}

import { LucideAngularModule } from 'lucide-angular';

@Component({
  selector: 'app-caja-cobro',
  standalone: true,
  imports: [CommonModule, FormsModule, LucideAngularModule],
  templateUrl: './caja-cobro.component.html',
  styleUrls: ['./caja-cobro.component.scss'],
  encapsulation: ViewEncapsulation.None,
})
export class CajaCobroComponent implements OnDestroy {
  private http = inject(HttpClient);
  private readonly baseUrl = `${backendOrigin()}/api`;

  // Exponer encodeURIComponent para usarlo en la plantilla
  encodeURIComponent = encodeURIComponent;

  @Input() isOpen = false;
  
  pedidoSignal = signal<PedidoParaCobro | null>(null);
  @Input() set pedido(val: PedidoParaCobro | null) {
    this.detenerPollingQrSip();
    this.pedidoSignal.set(val);
    this.qrSipData.set(null);
    this.errorQrSip.set('');
    this.estadoQrSip.set('PENDIENTE');
    this.montoDiferenteConfirmado.set(null);
    if (val) {
      if (val.metodoPagoPreferido?.toUpperCase() === 'QR') {
        this.metodoPago.set('QR');
      } else {
        this.metodoPago.set('EFECTIVO');
      }

      this.montoRecibido.set(null);
    }
  }
  get pedido() {
    return this.pedidoSignal();
  }

  @Output() close = new EventEmitter<void>();
  @Output() pagado = new EventEmitter<any>();

  // ── Signals de Estado ──
  metodoPago = signal<'EFECTIVO' | 'QR'>('EFECTIVO');
  montoRecibido = signal<number | null>(null);
  montoDiferenteConfirmado = signal<number | null>(null);
  isProcessing = signal(false);
  errorMsg = signal('');

  // ── Pasarela SIP / Banco BISA (QR Simple) ──
  qrSipData = signal<{
    alias: string;
    idQr: string;
    imagenQr: string;
    fechaVencimiento: string;
    bancoDestino: string;
    titular: string;
    monto: number;
    estado: string;
    pagado?: boolean;
    nombreCliente?: string | null;
    numeroOrdenOriginante?: string | null;
  } | null>(null);
  cargandoQrSip = signal(false);
  errorQrSip = signal('');
  verificandoQrSip = signal(false);
  estadoQrSip = signal<string>('PENDIENTE');

  // ── Computed Signals ──
  totalConDescuento = computed(() => {
    return this.pedidoSignal()?.subtotal ?? 0;
  });

  cambioCalculado = computed(() => {
    if (this.metodoPago() !== 'EFECTIVO') return 0;
    return Math.max(0, Math.round(((this.montoRecibido() ?? 0) - this.totalConDescuento()) * 100) / 100);
  });

  esMontoSuficiente = computed(() => {
    if (this.metodoPago() !== 'EFECTIVO') return true;
    const monto = this.montoRecibido();
    const total = this.totalConDescuento();
    return monto !== null && Number.isFinite(monto) && Number.isFinite(total) && total > 0 && monto >= total && monto <= 99999999.99 && Math.abs(monto * 100 - Math.round(monto * 100)) < 1e-7;
  });

  hayDiferenciaEfectivo = computed(() => {
    const pedido = this.pedidoSignal();
    const monto = this.montoRecibido();
    const anunciado = pedido?.montoPagaCon;
    return this.metodoPago() === 'EFECTIVO' && pedido?.metodoPagoPreferido?.toUpperCase() === 'EFECTIVO' &&
      anunciado != null && Number.isFinite(Number(anunciado)) && this.esMontoSuficiente() && monto !== null &&
      Math.round(monto * 100) !== Math.round(Number(anunciado) * 100);
  });

  diferenciaValidada = computed(() => !this.hayDiferenciaEfectivo() || this.montoDiferenteConfirmado() === this.montoRecibido());


  private qrPollingIntervalId: ReturnType<typeof setInterval> | null = null;

  ngOnDestroy() {
    this.detenerPollingQrSip();
  }

  private detenerPollingQrSip() {
    if (this.qrPollingIntervalId) {
      clearInterval(this.qrPollingIntervalId);
      this.qrPollingIntervalId = null;
    }
  }

  private iniciarPollingQrSip() {
    this.detenerPollingQrSip();
    this.qrPollingIntervalId = setInterval(() => {
      if (
        !this.isOpen ||
        !this.pedidoSignal() ||
        this.metodoPago() !== 'QR' ||
        !['PENDIENTE', 'DESCONOCIDO'].includes(this.estadoQrSip()) ||
        !this.qrSipData()?.alias
      ) {
        this.detenerPollingQrSip();
        return;
      }
      if (!this.verificandoQrSip() && !this.isProcessing()) {
        this.verificarEstadoQrSip(true);
      }
    }, 5000);
  }

  // ── Acciones ──
  seleccionarMetodo(metodo: 'EFECTIVO' | 'QR') {
    this.montoDiferenteConfirmado.set(null);
    this.metodoPago.set(metodo);
    this.errorMsg.set('');
    if (metodo === 'QR') {
      if (this.qrSipData() && ['PENDIENTE', 'DESCONOCIDO'].includes(this.estadoQrSip())) {
        this.iniciarPollingQrSip();
      }
    } else {
      this.detenerPollingQrSip();
    }
  }

  generarQrSip() {
    if (this.cargandoQrSip() || this.qrSipData()) return;
    const p = this.pedidoSignal();
    const monto = Number((p?.subtotal ?? 0).toFixed(2));
    if (monto <= 0) {
      this.errorQrSip.set('El monto debe ser mayor a Bs. 0.00.');
      return;
    }

    this.detenerPollingQrSip();
    this.cargandoQrSip.set(true);
    this.errorQrSip.set('');
    this.estadoQrSip.set('PENDIENTE');

    this.http
      .post<any>(`${this.baseUrl}/caja/qr/generar`, {
        monto,
        mesaNumero: p?.mesaNumero || 'CAJA',
        glosa: `Mesa ${p?.mesaNumero || ''} Tukuypaj`.trim(),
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
          } else if (estado === 'PENDIENTE' || estado === 'DESCONOCIDO') {
            this.iniciarPollingQrSip();
          }
        },
        error: (err) => {
          this.cargandoQrSip.set(false);
          const msg =
            err?.error?.message ||
            'No se pudo generar el QR oficial con Banco BISA / SIP.';
          this.errorQrSip.set(Array.isArray(msg) ? msg.join(', ') : msg);
        },
      });
  }

  verificarEstadoQrSip(silencioso = false) {
    const alias = this.qrSipData()?.alias;
    if (!alias) return;

    if (this.verificandoQrSip()) return;
    this.verificandoQrSip.set(true);
    if (!silencioso) {
      this.errorQrSip.set('');
    }

    this.http
      .get<any>(`${this.baseUrl}/caja/qr/estado/${encodeURIComponent(alias)}`)
      .subscribe({
        next: (res) => {
          const data = res?.data ?? res;
          const estado = (data?.estadoActual || 'PENDIENTE').toUpperCase();
          this.estadoQrSip.set(data?.pagado ? 'PAGADO' : estado);
          const actual = this.qrSipData();
          if (actual) {
            this.qrSipData.set({
              ...actual,
              estado,
              pagado: Boolean(data?.pagado || estado === 'PAGADO'),
              nombreCliente: data?.nombreCliente ?? actual.nombreCliente,
              numeroOrdenOriginante:
                data?.numeroOrdenOriginante ?? actual.numeroOrdenOriginante,
            });
          }
          this.verificandoQrSip.set(false);
          if (data?.pagado || estado === 'PAGADO') {
            this.detenerPollingQrSip();
          } else if (estado !== 'PENDIENTE') {
            this.detenerPollingQrSip();
          }
        },
        error: (err) => {
          this.verificandoQrSip.set(false);
          if (!silencioso) {
            const msg =
              err?.error?.message || 'No se pudo consultar el estado en SIP.';
            this.errorQrSip.set(Array.isArray(msg) ? msg.join(', ') : msg);
          }
        },
      });
  }

  onMontoInput(value: string) {
    this.establecerMonto(value.trim() === '' ? null : Number(value));
  }

  establecerMonto(monto: number | null) {
    this.montoDiferenteConfirmado.set(null);
    this.montoRecibido.set(monto);
  }

  confirmarDiferencia(confirmada: boolean) {
    this.montoDiferenteConfirmado.set(confirmada ? this.montoRecibido() : null);
  }


  confirmarPago() {
    if (!this.pedido || this.isProcessing()) return;
    if (!this.esMontoSuficiente()) {
      this.errorMsg.set('Ingresa el monto recibido, igual o mayor al total y con hasta dos decimales.');
      return;
    }
    if (!this.diferenciaValidada()) {
      this.errorMsg.set('Confirma el monto recibido antes de registrar el cobro.');
      return;
    }

    this.isProcessing.set(true);
    this.errorMsg.set('');

    const payload = {
      pedidoId: this.pedido.pedidoId,
      metodoPago: this.metodoPago(),
      aliasQr: this.metodoPago() === 'QR' ? this.qrSipData()?.alias : undefined,
      montoRecibido: this.metodoPago() === 'EFECTIVO'
        ? this.montoRecibido()
        : this.totalConDescuento(),
      nit: null,
      razonSocial: null,
    };

    this.http.post<any>(`${this.baseUrl}/caja/registrar-pago`, payload).subscribe({
      next: (res) => {
        this.isProcessing.set(false);
        this.pagado.emit(res.data || res);
      },
      error: (err) => {
        this.isProcessing.set(false);
        const mensaje = err.error?.message || err.error?.data?.message || 'Error al procesar el pago.';
        this.errorMsg.set(Array.isArray(mensaje) ? mensaje.join(' ') : mensaje);
      },
    });
  }

  cerrarModal() {
    if (!this.isProcessing()) {
      this.resetState();
      this.close.emit();
    }
  }

  private resetState() {
    this.detenerPollingQrSip();
    this.metodoPago.set('EFECTIVO');
    this.montoRecibido.set(null);
    this.montoDiferenteConfirmado.set(null);
    this.errorMsg.set('');
  }
}
