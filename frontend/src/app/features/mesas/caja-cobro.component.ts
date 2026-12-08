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
  private readonly baseUrl = 'http://localhost:3000/api';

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
    if (val) {
      if (val.metodoPagoPreferido?.toUpperCase() === 'QR') {
        this.metodoPago.set('QR');
        this.generarQrSip();
      } else {
        this.metodoPago.set('EFECTIVO');
      }

      if (val.montoPagaCon && Number(val.montoPagaCon) >= val.subtotal) {
        this.montoRecibido.set(Number(val.montoPagaCon));
      } else {
        this.montoRecibido.set(val.subtotal);
      }
    }
  }
  get pedido() {
    return this.pedidoSignal();
  }

  @Output() close = new EventEmitter<void>();
  @Output() pagado = new EventEmitter<any>();

  // ── Signals de Estado ──
  metodoPago = signal<'EFECTIVO' | 'QR'>('EFECTIVO');
  montoRecibido = signal<number>(0);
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
    return Math.max(0, this.montoRecibido() - this.totalConDescuento());
  });

  esMontoSuficiente = computed(() => {
    if (this.metodoPago() !== 'EFECTIVO') return true;
    return this.montoRecibido() >= this.totalConDescuento();
  });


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
        this.estadoQrSip() !== 'PENDIENTE' ||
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
    this.metodoPago.set(metodo);
    this.errorMsg.set('');
    if (metodo === 'QR') {
      if (!this.qrSipData() && !this.cargandoQrSip()) {
        this.generarQrSip();
      } else if (this.estadoQrSip() === 'PENDIENTE') {
        this.iniciarPollingQrSip();
      }
    } else {
      this.detenerPollingQrSip();
    }
  }

  generarQrSip() {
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
          this.estadoQrSip.set(estado);
          this.cargandoQrSip.set(false);
          if (data?.pagado || estado === 'PAGADO') {
            this.detenerPollingQrSip();
          } else if (estado === 'PENDIENTE') {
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

    if (!silencioso) {
      this.verificandoQrSip.set(true);
      this.errorQrSip.set('');
    }

    this.http
      .get<any>(`${this.baseUrl}/caja/qr/estado/${encodeURIComponent(alias)}`)
      .subscribe({
        next: (res) => {
          const data = res?.data ?? res;
          const estado = (data?.estadoActual || 'PENDIENTE').toUpperCase();
          this.estadoQrSip.set(estado);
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
            if (!this.isProcessing()) {
              this.confirmarPago();
            }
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
    this.montoRecibido.set(parseFloat(value) || 0);
  }



  confirmarPago() {
    if (!this.pedido) return;
    if (!this.esMontoSuficiente()) {
      this.errorMsg.set('El monto recibido es insuficiente.');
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
        this.errorMsg.set(
          err.error?.message || err.error?.data?.message || 'Error al procesar el pago.',
        );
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
    this.montoRecibido.set(0);
    this.errorMsg.set('');
  }
}
