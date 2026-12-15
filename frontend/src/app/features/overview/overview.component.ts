import { backendOrigin } from '../../backend-origin';
import { Component, OnInit, OnDestroy, inject, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { AuthService } from '../../core/services/auth.service';
import { SocketService } from '../../core/services/socket.service';
import { Subscription } from 'rxjs';

import { LucideAngularModule } from 'lucide-angular';

@Component({
  selector: 'app-overview',
  standalone: true,
  imports: [CommonModule, LucideAngularModule],
  templateUrl: './overview.component.html',
  styleUrls: ['./overview.component.scss']
})
export class DashboardOverviewComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private authService = inject(AuthService);
  private socketService = inject(SocketService);
  private router = inject(Router);
  private readonly baseUrl = `${backendOrigin()}/api`;

  user = this.authService.currentUserSignal;

  // KPI Signals
  totalRecaudado = signal(0);
  ocupacionActual = signal('0 / 0 Mesas');
  ocupacionPorcentaje = signal(0);
  comandasActivas = signal(0);
  platoEstrella = signal('Ninguno');

  // Real-time Caja & Shift state
  cajaActiva = signal<any | null>(null);

  // Live Feed & Toasts
  movimientos = signal<any[]>([]);
  toasts = signal<any[]>([]);

  // Tables State for Donut Chart
  mesas = signal<any[]>([]);

  // Drawer States
  isDrawerOpen = signal(false);
  pedidosActivos = signal<any[]>([]);
  cargandoActivos = signal(false);

  // Live Update Flash States
  flashRecaudado = signal(false);
  flashOcupacion = signal(false);
  flashComandas = signal(false);
  flashPlato = signal(false);

  private subs: Subscription[] = [];

  // Computed property to check if cash drawer is open
  isCajaAbierta = computed(() => {
    const caja = this.cajaActiva();
    return !!caja && caja.estado === 'ABIERTA';
  });

  readonly fechaActual = signal(new Date());
  readonly fechaLegible = computed(() => new Intl.DateTimeFormat('es-BO', { weekday: 'long', day: 'numeric', month: 'long' }).format(this.fechaActual()));
  readonly resumenEstado = signal<'cargando' | 'listo' | 'error'>('cargando');
  readonly mesasEstado = signal<'cargando' | 'listo' | 'error'>('cargando');
  readonly cajaEstado = signal<'cargando' | 'listo' | 'error'>('cargando');
  readonly puedeAbrirMesas = computed(() => ['ADMIN', 'MESERO', 'CAJERO'].includes(this.user()?.rol || ''));
  readonly puedeAbrirCaja = computed(() => ['ADMIN', 'CAJERO'].includes(this.user()?.rol || ''));
  readonly mesasActivas = computed(() => this.mesas().filter((mesa) => mesa.activa !== false));
  readonly libres = computed(() => this.mesasActivas().filter((mesa) => mesa.estado === 'LIBRE').length);
  readonly ocupadas = computed(() => this.mesasActivas().filter((mesa) => mesa.estado === 'OCUPADA').length);
  readonly porCobrar = computed(() => this.mesasActivas().filter((mesa) => mesa.estado === 'POR_COBRAR').length);
  private reloj?: ReturnType<typeof setInterval>;

  ngOnInit() {
    if (!this.authService.tienePermiso('puedeVerFinanzas')) {
      if (this.authService.tienePermiso('puedeTomarPedidos')) {
        this.router.navigate(['/dashboard/mesas']);
        return;
      }
      if (this.authService.tienePermiso('puedeOperarCocina')) {
        this.router.navigate(['/dashboard/cocina']);
        return;
      }
      if (this.authService.tienePermiso('puedeCobrarCaja')) {
        this.router.navigate(['/dashboard/control-caja']);
        return;
      }
    }

    this.cargarResumenHoy();
    this.cargarMesas();
    this.cargarCajaActiva();
    this.suscribirAActualizaciones();
    this.reloj = setInterval(() => this.fechaActual.set(new Date()), 60000);
  }

  ngOnDestroy() {
    this.subs.forEach((s) => s.unsubscribe());
    if (this.reloj) clearInterval(this.reloj);
  }

  getSaludo(): string {
    const hora = new Date().getHours();
    const nombre = this.user()?.nombre?.split(' ')[0] || 'equipo';
    if (hora >= 6 && hora < 12) {
      return `¡Buen día, ${nombre}!`;
    } else if (hora >= 12 && hora < 19) {
      return `¡Buenas tardes, ${nombre}!`;
    } else {
      return `¡Buenas noches, ${nombre}!`;
    }
  }

  triggerFlash(kpi: 'recaudado' | 'ocupacion' | 'comandas' | 'plato') {
    if (kpi === 'recaudado') {
      this.flashRecaudado.set(true);
      setTimeout(() => this.flashRecaudado.set(false), 1500);
    } else if (kpi === 'ocupacion') {
      this.flashOcupacion.set(true);
      setTimeout(() => this.flashOcupacion.set(false), 1500);
    } else if (kpi === 'comandas') {
      this.flashComandas.set(true);
      setTimeout(() => this.flashComandas.set(false), 1500);
    } else if (kpi === 'plato') {
      this.flashPlato.set(true);
      setTimeout(() => this.flashPlato.set(false), 1500);
    }
  }

  cargarCajaActiva() {
    this.http.get<any>(`${this.baseUrl}/caja/resumen-activa`).subscribe({
      next: (res) => {
        this.cajaActiva.set(res.data || null);
        this.cajaEstado.set('listo');
      },
      error: (err) => {
        console.error('Error cargando caja activa', err);
        this.cajaActiva.set(null);
        this.cajaEstado.set('error');
      }
    });
  }

  cargarResumenHoy() {
    this.http.get<any>(`${this.baseUrl}/analitica/resumen-hoy`).subscribe({
      next: (res) => {
        const data = res.data || {};
        this.resumenEstado.set('listo');
        if (data.kpis) {
          this.totalRecaudado.set(Number(data.kpis.totalRecaudado));
          this.ocupacionActual.set(data.kpis.ocupacionActual);
          this.ocupacionPorcentaje.set(Number(data.kpis.ocupacionPorcentaje));
          this.comandasActivas.set(Number(data.kpis.comandasActivas));
          this.platoEstrella.set(data.kpis.platoEstrella);
        }
        if (data.movimientos) {
          this.movimientos.set(data.movimientos);
        }
      },
      error: (err) => { console.error('Error cargando analíticas de hoy', err); this.resumenEstado.set('error'); }
    });
  }

  cargarMesas() {
    this.http.get<any>(`${this.baseUrl}/mesas`).subscribe({
      next: (res) => {
        this.mesas.set(res.data || []);
        this.mesasEstado.set('listo');
      },
      error: (err) => { console.error('Error cargando mesas', err); this.mesasEstado.set('error'); }
    });
  }

  navegarAMesas() {
    this.router.navigate(['/dashboard/mesas']);
  }

  navegarACaja() {
    this.router.navigate(['/dashboard/control-caja']);
  }

  navegarACarta() {
    this.router.navigate(['/dashboard/carta']);
  }

  toggleDrawer() {
    this.isDrawerOpen.update((v) => !v);
    if (this.isDrawerOpen()) {
      this.cargarPedidosActivos();
    }
  }

  cargarPedidosActivos() {
    this.cargandoActivos.set(true);
    this.http.get<any>(`${this.baseUrl}/pedidos/activos`).subscribe({
      next: (res) => {
        this.pedidosActivos.set(res.data || []);
        this.cargandoActivos.set(false);
      },
      error: (err) => {
        console.error('Error cargando pedidos activos', err);
        this.cargandoActivos.set(false);
      }
    });
  }

  suscribirAActualizaciones() {
    const subMesa = this.socketService
      .onEvent<any>('mesa:estado-actualizado')
      .subscribe(() => {
        this.cargarResumenHoy();
        this.cargarMesas();
        this.triggerFlash('ocupacion');
      });

    const subPedido = this.socketService
      .onEvent<any>('pedido:creado')
      .subscribe(() => {
        this.cargarResumenHoy();
        this.cargarMesas();
        if (this.isDrawerOpen()) {
          this.cargarPedidosActivos();
        }
        this.triggerFlash('comandas');
        this.triggerFlash('recaudado');
      });

    const subPedidoAct = this.socketService
      .onEvent<any>('pedido:estado-actualizado')
      .subscribe(() => {
        this.cargarResumenHoy();
        this.cargarMesas();
        if (this.isDrawerOpen()) {
          this.cargarPedidosActivos();
        }
        this.triggerFlash('comandas');
        this.triggerFlash('recaudado');
      });

    const subPedidoIa = this.socketService
      .onEvent<any>('pedido:ia-creado')
      .subscribe((payload) => {
        this.cargarResumenHoy();
        this.cargarMesas();
        if (this.isDrawerOpen()) {
          this.cargarPedidosActivos();
        }
        this.triggerFlash('comandas');
        this.triggerFlash('recaudado');
        this.mostrarToastIa(payload);
      });

    const subMeseroLlamado = this.socketService
      .onEvent<any>('mesero:llamado')
      .subscribe((payload) => {
        this.mostrarToastMesero(payload);
      });

    const subCajaCerrada = this.socketService
      .onEvent<any>('caja:cerrada')
      .subscribe(() => {
        this.cargarCajaActiva();
        this.cargarResumenHoy();
      });

    const subTransaccion = this.socketService
      .onEvent<any>('transaccion:creada')
      .subscribe(() => {
        this.cargarCajaActiva();
        this.cargarResumenHoy();
      });

    this.subs.push(subMesa, subPedido, subPedidoAct, subPedidoIa, subMeseroLlamado, subCajaCerrada, subTransaccion);
  }

  mostrarToastMesero(payload: any) {
    const mesaNumero = payload?.mesaNumero || 'Mesa';
    const motivo = payload?.motivo || 'Atención presencial solicitada';
    const id = Date.now() + Math.random();

    const nuevoToast = {
      id,
      mesaNumero,
      total: 0,
      count: 0,
      esMeseroLlamado: true,
      motivo,
      timestamp: new Date()
    };

    this.toasts.update((arr) => [...arr, nuevoToast]);
    this.playNotificationSound();

    setTimeout(() => {
      this.removerToast(id);
    }, 10000);
  }

  mostrarToastIa(payload: any) {
    const pedido = payload.pedido || {};
    const mesaNumero = payload.mesaNumero || 'Mesa';
    const total = Number(pedido.total || 0);
    const count = pedido.detalles?.length || 0;

    const id = Date.now() + Math.random();
    const nuevoToast = {
      id,
      mesaNumero,
      total,
      count,
      detalles: pedido.detalles || [],
      timestamp: new Date()
    };

    this.toasts.update((arr) => [...arr, nuevoToast]);
    this.playNotificationSound();

    setTimeout(() => {
      this.removerToast(id);
    }, 8000);
  }

  removerToast(id: number) {
    this.toasts.update((arr) => arr.filter((t) => t.id !== id));
  }

  playNotificationSound() {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      if (!ctx) return;

      const playTone = (freq: number, start: number, duration: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        
        gain.gain.setValueAtTime(0.08, start);
        gain.gain.exponentialRampToValueAtTime(0.001, start + duration);

        osc.start(start);
        osc.stop(start + duration);
      };

      const now = ctx.currentTime;
      playTone(523.25, now, 0.2); // C5
      playTone(659.25, now + 0.12, 0.35); // E5
    } catch (e) {
      console.warn('AudioContext no inicializado (requiere interacción previa):', e);
    }
  }

  formatRelativeTime(dateStr: string): string {
    if (!dateStr) return '';
    const date = new Date(dateStr);
    const diffMs = Date.now() - date.getTime();
    const diffSecs = Math.floor(diffMs / 1000);
    const diffMins = Math.floor(diffSecs / 60);
    const diffHrs = Math.floor(diffMins / 60);

    if (diffSecs < 10) return 'Hace un momento';
    if (diffSecs < 60) return `Hace ${diffSecs} s`;
    if (diffMins < 60) return `Hace ${diffMins} min`;
    if (diffHrs < 24) return `Hace ${diffHrs} ${diffHrs === 1 ? 'hora' : 'horas'}`;
    
    return date.toLocaleTimeString('es-BO', { hour: '2-digit', minute: '2-digit' });
  }
}

