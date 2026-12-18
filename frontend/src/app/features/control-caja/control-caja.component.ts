import { backendOrigin } from '../../backend-origin';
import { Component, inject, OnInit, OnDestroy, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { HttpClient } from '@angular/common/http';
import { SocketService } from '../../core/services/socket.service';
import { AuthService } from '../../core/services/auth.service';
import { ComprobanteComponent, DatosRecibo } from '../mesas/comprobante.component';
import { Subscription } from 'rxjs';
import { LucideAngularModule } from 'lucide-angular';
import { ActivatedRoute } from '@angular/router';

export function turnoDeDiaAnterior(apertura: string | Date | null | undefined, ahora = new Date()): boolean {
  if (!apertura) return false;
  const fecha = new Date(apertura);
  if (!Number.isFinite(fecha.getTime()) || !Number.isFinite(ahora.getTime())) return false;
  const formato = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' });
  return formato.format(fecha) < formato.format(ahora);
}

/** Conserva el texto mientras se edita; solo acepta importes completos sin separadores de miles. */
export function interpretarMonto(texto: string): number | null {
  if (!/^(?:\d{1,8}(?:[.,]\d{1,2})?|[.,]\d{1,2})$/.test(texto)) return null;
  const monto = Number(texto.replace(',', '.'));
  return Number.isFinite(monto) && monto <= 99999999.99 ? monto : null;
}

export interface EgresoCaja {
  id: string;
  monto: number;
  motivo: string;
  autoriza: string;
  hora: string;
}

export interface CierreHistorico {
  id: string;
  cajero: string;
  apertura: string;
  cierre: string;
  montoApertura: number;
  montoCierre: number | null;
  totalVentas: number;
  totalEfectivo: number;
  totalQr: number;
  totalTarjeta: number;
  totalEgresos: number | null;
  balanceEsperado: number | null;
  diferencia: number | null;
  auditoriaDisponible: boolean;
  cerradoPor: string | null;
  transaccionesCount: number;
}

@Component({
  selector: 'app-control-caja',
  standalone: true,
  imports: [CommonModule, FormsModule, ComprobanteComponent, LucideAngularModule],
  templateUrl: './control-caja.component.html',
  styleUrls: ['./control-caja.component.scss', './arqueo.component.scss', './apertura.component.scss']
})
export class ControlCajaComponent implements OnInit, OnDestroy {
  private http = inject(HttpClient);
  private socketService = inject(SocketService);
  private authService = inject(AuthService);
  private route = inject(ActivatedRoute);
  readonly esReportes = this.route.snapshot.data['reportes'] === true;

  private readonly baseUrl = `${backendOrigin()}/api`;
  private subscriptions = new Subscription();

  // ── Pestañas de Vista ──
  activeTab = signal<'caja' | 'historial' | 'cierres' | 'auditoria' | 'reportes'>('caja');
  activeCaja = signal<any | null>(null);
  transacciones = signal<any[]>([]);
  historialCajas = signal<CierreHistorico[]>([]);
  loadingCaja = signal(false);
  loadingHistorial = signal(false);
  errorHistorial = signal('');
  loadingCierres = signal(false);
  errorCierres = signal('');
  busquedaCierres = signal('');
  filtroCierres = signal<'TODOS' | 'CUADRADO' | 'DIFERENCIA' | 'SIN_DETALLE'>('TODOS');
  cierresFiltrados = computed(() => {
    const busqueda = this.busquedaCierres().trim().toLocaleLowerCase('es');
    return this.historialCajas().filter(c => {
      const filtro = this.filtroCierres();
      const sinDetalle = !c.auditoriaDisponible || c.diferencia === null;
      if (filtro === 'CUADRADO' && (sinDetalle || c.diferencia !== 0)) return false;
      if (filtro === 'DIFERENCIA' && (sinDetalle || c.diferencia === 0)) return false;
      if (filtro === 'SIN_DETALLE' && !sinDetalle) return false;
      return !busqueda || [c.id, c.cajero, c.cerradoPor || ''].some(v => v.toLocaleLowerCase('es').includes(busqueda));
    });
  });
  eventosAuditoria = signal<any[]>([]);
  loadingAuditoria = signal(false);
  cargandoMasAuditoria = signal(false);
  errorAuditoria = signal('');
  filtroAuditoria = signal('TODOS');
  buscarAuditoria = signal('');
  auditoriaDesde = signal('');
  auditoriaHasta = signal('');
  siguienteAuditoria = signal<string | null>(null);
  private filtrosAuditoriaAplicados = signal('');
  filtrosAuditoriaPendientes = computed(() => this.filtrosAuditoriaAplicados() !== this.claveFiltrosAuditoria());
  private claveFiltrosAuditoria(): string {
    return JSON.stringify([this.filtroAuditoria(), this.buscarAuditoria().trim(), this.auditoriaDesde(), this.auditoriaHasta()]);
  }
  private fechaBolivia = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  reporteDesde = signal(this.fechaBolivia);
  reporteHasta = signal(this.fechaBolivia);
  reporteVentas = signal<any | null>(null);
  cargandoReporte = signal(false);
  errorReporte = signal('');
  reporteDesactualizado = computed(() => {
    const reporte = this.reporteVentas();
    return !!reporte && (reporte.desde !== this.reporteDesde() || reporte.hasta !== this.reporteHasta());
  });
  errorMsg = signal('');

  // ── Apertura de Turno ──
  montoAperturaInput = signal<number | null>(null);
  montoAperturaTexto = signal('');
  isAbriendoCaja = signal(false);
  aperturaError = signal('');

  // ── Salidas de Efectivo (Egresos de Caja Chica) ──
  egresoModalOpen = signal(false);
  egresoMonto = signal<number | null>(null);
  egresoMontoTexto = signal('');
  egresoMotivo = signal<string>('');
  egresoAutoriza = signal<string>('');
  isRegistrandoEgreso = signal(false);
  egresoError = signal('');

  // ── Arqueo & Cierre de Caja ──
  cerrarCajaModalOpen = signal(false);
  montoCierreFisico = signal<number | null>(null);
  montoCierreTexto = signal('');
  isCerrando = signal(false);
  cierreError = signal('');
  cierreExitosoResult = signal<any | null>(null);

  // Modo de conteo de arqueo
  modoConteo = signal<'directo' | 'calculadora'>('directo');
  private denominacionesInvalidas = new Set<string>();
  readonly denominaciones: { clave: 'b200' | 'b100' | 'b50' | 'b20' | 'b10' | 'm5' | 'm2' | 'm1' | 'm05' | 'm02' | 'm01'; etiqueta: string; tipo: string }[] = [
    { clave: 'b200', etiqueta: '200', tipo: 'Billete' }, { clave: 'b100', etiqueta: '100', tipo: 'Billete' },
    { clave: 'b50', etiqueta: '50', tipo: 'Billete' }, { clave: 'b20', etiqueta: '20', tipo: 'Billete' },
    { clave: 'b10', etiqueta: '10', tipo: 'Billete' }, { clave: 'm5', etiqueta: '5', tipo: 'Moneda' },
    { clave: 'm2', etiqueta: '2', tipo: 'Moneda' }, { clave: 'm1', etiqueta: '1', tipo: 'Moneda' },
    { clave: 'm05', etiqueta: '0,50', tipo: 'Moneda' },
    { clave: 'm02', etiqueta: '0,20', tipo: 'Moneda' }, { clave: 'm01', etiqueta: '0,10', tipo: 'Moneda' },
  ];
  conteoBilletes = signal({
    b200: 0,
    b100: 0,
    b50: 0,
    b20: 0,
    b10: 0,
    m5: 0,
    m2: 0,
    m1: 0,
    m05: 0,
    m02: 0,
    m01: 0,
  });

  // Ticket de Cierre Z Imprimible
  ticketZModalOpen = signal(false);
  datosTicketZ = signal<any | null>(null);

  // ── Filtros (Historial Tab) ──
  filtroMetodo = signal<string>('TODOS');
  searchQuery = signal<string>('');

  // Comprobante Recibo Modal State
  verComprobanteModal = signal(false);
  datosComprobanteSelected = signal<DatosRecibo | null>(null);

  // User Context
  currentUser = this.authService.currentUserSignal;
  isAdmin = computed(() => this.currentUser()?.rol === 'ADMIN');
  turnoEsAnterior(): boolean { return turnoDeDiaAnterior(this.activeCaja()?.apertura); }

  // ── Computed Stats de Caja ──
  montoApertura = computed(() => this.activeCaja()?.montoApertura ?? 0);
  ventasEfectivo = computed(() => this.activeCaja()?.totalEfectivo ?? 0);
  ventasTarjeta = computed(() => this.activeCaja()?.totalTarjeta ?? 0);
  ventasQr = computed(() => this.activeCaja()?.totalQr ?? 0);
  ventasTotales = computed(() => this.activeCaja()?.totalVentas ?? 0);
  totalEgresos = computed(() => this.activeCaja()?.totalEgresos ?? 0);
  egresosList = computed<EgresoCaja[]>(() => this.activeCaja()?.egresos ?? []);

  // Balance neto teórico de efectivo físico = Fondo Apertura + Ventas Efectivo - Egresos
  balanceTeorico = computed(() => {
    return Math.round((this.montoApertura() + this.ventasEfectivo() - this.totalEgresos()) * 100) / 100;
  });

  // Total acumulado por calculadora de billetes
  totalCalculadora = computed(() => {
    const c = this.conteoBilletes();
    return Math.round((
      c.b200 * 200 +
      c.b100 * 100 +
      c.b50 * 50 +
      c.b20 * 20 +
      c.b10 * 10 +
      c.m5 * 5 +
      c.m2 * 2 +
      c.m1 * 1 +
      c.m05 * 0.5 + c.m02 * 0.2 + c.m01 * 0.1
    ) * 100) / 100;
  });

  // Discrepancia calculada dinámicamente en el arqueo
  diferenciaArqueo = computed(() => {
    const fisico = this.montoCierreFisico() ?? 0;
    return Math.round((fisico - this.balanceTeorico()) * 100) / 100;
  });

  diferenciaAbsoluta = computed(() => Math.abs(this.diferenciaArqueo()));

  // ── Transacciones Filtradas ──
  transaccionesFiltradas = computed(() => {
    let list = this.transacciones();
    const metodo = this.filtroMetodo();
    const q = this.searchQuery().toLowerCase().trim();

    if (metodo !== 'TODOS') {
      list = list.filter((t) => t.metodoPago === metodo);
    }

    if (q) {
      list = list.filter((t) =>
        (t.nroRecibo && t.nroRecibo.toLowerCase().includes(q)) ||
        (t.mesero?.nombre && t.mesero.nombre.toLowerCase().includes(q)) ||
        (t.cajero?.nombre && t.cajero.nombre.toLowerCase().includes(q)) ||
        (t.mesa?.numero && t.mesa.numero.toString().includes(q)) ||
        (t.total && t.total.toString().includes(q))
      );
    }

    return list;
  });

  volumenTotalFiltrado = computed(() => {
    return Math.round(this.transaccionesFiltradas().reduce((sum, t) => sum + (Number(t.total) || 0), 0) * 100) / 100;
  });

  totalTransaccionesCount = computed(() => {
    return this.transaccionesFiltradas().length;
  });

  ngOnInit() {
    if (this.esReportes) {
      this.activeTab.set('reportes');
      this.cargarReporte();
    } else {
      this.cargarDatosCaja();
      this.cargarHistorial();
      this.suscribirEventosRealTime();
    }
  }

  ngOnDestroy() {
    this.subscriptions.unsubscribe();
  }

  // ── Carga de Datos ──
  cargarDatosCaja(silent = false) {
    if (!silent && !this.activeCaja()) {
      this.loadingCaja.set(true);
    }
    this.errorMsg.set('');
    this.http.get<any>(`${this.baseUrl}/caja/resumen-activa`).subscribe({
      next: (res) => {
        this.activeCaja.set(res.data);
        this.loadingCaja.set(false);
      },
      error: (err) => {
        console.error('Error al cargar caja activa:', err);
        if (!silent) this.errorMsg.set('No se pudo obtener el resumen de caja activa.');
        this.loadingCaja.set(false);
      },
    });
  }

  cargarHistorial(silent = false) {
    if (!silent && this.transacciones().length === 0) {
      this.loadingHistorial.set(true);
    }
    this.errorHistorial.set('');
    this.http.get<any>(`${this.baseUrl}/caja/transacciones-hoy`).subscribe({
      next: (res) => {
        this.transacciones.set(res.data || []);
        this.loadingHistorial.set(false);
      },
      error: (err) => {
        console.error('Error al cargar transacciones:', err);
        this.errorHistorial.set('No se pudieron cargar los cobros. Vuelve a intentarlo.');
        this.loadingHistorial.set(false);
      },
    });
  }

  cargarHistorialCajas() {
    this.loadingCierres.set(true);
    this.errorCierres.set('');
    this.http.get<any>(`${this.baseUrl}/caja/historial-cajas`).subscribe({
      next: (res) => {
        this.historialCajas.set(res.data || []);
        this.loadingCierres.set(false);
      },
      error: (err) => {
        console.error('Error al cargar historial de cierres:', err);
        this.errorCierres.set('No se pudieron cargar los cierres. Inténtalo nuevamente.');
        this.loadingCierres.set(false);
      },
    });
  }

  // ── Suscripción WebSockets ──
  private suscribirEventosRealTime() {
    const subTransaccion = this.socketService.onEvent<any>('transaccion:creada').subscribe({
      next: () => {
        this.cargarHistorial(true);
        this.cargarDatosCaja(true);
      },
    });

    const subCajaCerrada = this.socketService.onEvent<any>('caja:cerrada').subscribe({
      next: (data) => {
        if (this.activeCaja()?.id === data.cajaId) {
          this.activeCaja.update((c) => (c ? { ...c, estado: 'CERRADA', montoCierre: data.montoCierre } : null));
        }
        this.cargarDatosCaja(true);
        if (this.activeTab() === 'cierres') {
          this.cargarHistorialCajas();
        }
      },
    });

    this.subscriptions.add(subTransaccion);
    this.subscriptions.add(subCajaCerrada);
  }

  // ── Navegación de Pestañas ──
  cambiarPestana(tab: 'caja' | 'historial' | 'cierres' | 'auditoria' | 'reportes') {
    this.activeTab.set(tab);
    if (tab === 'caja') {
      this.cargarDatosCaja(true);
    } else if (tab === 'historial') {
      this.cargarHistorial(true);
    } else if (tab === 'cierres') {
      this.cargarHistorialCajas();
    } else if (tab === 'auditoria' && this.isAdmin()) {
      this.cargarAuditoria();
    } else if (tab === 'reportes' && this.isAdmin()) {
      this.cargarReporte();
    }
  }

  cargarReporte() {
    if (!this.reporteDesde() || !this.reporteHasta() || this.reporteDesde() > this.reporteHasta()) {
      this.errorReporte.set('Selecciona un rango de fechas válido.');
      return;
    }
    this.errorReporte.set('');
    this.reporteVentas.set(null);
    this.cargandoReporte.set(true);
    this.http.get<any>(`${this.baseUrl}/caja/reporte-ventas`, { params: { desde: this.reporteDesde(), hasta: this.reporteHasta() } }).subscribe({
      next: res => { this.reporteVentas.set(res.data); this.cargandoReporte.set(false); },
      error: err => { this.errorReporte.set(err.error?.message || 'No se pudo cargar el reporte.'); this.cargandoReporte.set(false); },
    });
  }

  seleccionarPeriodo(dias: number) {
    const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const inicio = new Date(`${hoy}T12:00:00Z`);
    inicio.setUTCDate(inicio.getUTCDate() - (dias - 1));
    this.reporteDesde.set(inicio.toISOString().slice(0, 10));
    this.reporteHasta.set(hoy);
    this.cargarReporte();
  }

  etiquetaMetodo(metodo: string): string {
    return ({ EFECTIVO: 'Efectivo', QR: 'Transferencia QR', TARJETA: 'Tarjeta', MIXTO: 'Mixto' } as Record<string, string>)[metodo] || metodo;
  }

  formatearDuracion(minutos: number): string {
    const total = Math.max(0, Math.round(minutos));
    const horas = Math.floor(total / 60);
    const resto = total % 60;
    return horas ? `${horas} h ${resto} min` : `${resto} min`;
  }

  descargarReporte() {
    const reporte = this.reporteVentas();
    if (!reporte || this.reporteDesactualizado()) return;
    const celda = (valor: unknown) => {
      let texto = String(valor ?? '');
      if (/^[=+\-@\t\r]/.test(texto)) texto = `'${texto}`;
      return `"${texto.replace(/"/g, '""')}"`;
    };
    const filas: unknown[][] = [
      ['Reporte interno de cobros', `${reporte.desde} a ${reporte.hasta}`],
      ['Zona horaria', 'America/La_Paz'], ['Total cobrado (Bs.)', reporte.total], ['Cobros', reporte.cantidad], [],
      ['Método', 'Cobros', 'Total (Bs.)'],
      ...reporte.metodos.map((m: any) => [m.metodo, m.cantidad, m.total]), [],
      ['Promedio apertura a cobro (min)', reporte.tiempoPromedioHastaCobroMin ?? 'Sin datos'],
      ['Pedidos con tiempo válido', reporte.tiemposValidos], [],
      ['Tiempo desde registro hasta listo (min)', reporte.tiempoPromedioHastaListoMin ?? 'Sin datos'],
      ['Ítems con tiempo de listo', reporte.itemsConTiempo], [],
      ['Producto en cuentas cobradas', 'Cantidad'],
      ...reporte.masPedidos.map((p: any) => [p.nombre, p.cantidad]),
    ];
    const contenido = '\uFEFF' + filas.map(fila => fila.map(celda).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([contenido], { type: 'text/csv;charset=utf-8' }));
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = `cobros-${reporte.desde}-${reporte.hasta}.csv`;
    enlace.click();
    URL.revokeObjectURL(url);
  }

  cargarAuditoria(cargarMas = false) {
    if (this.loadingAuditoria() || this.cargandoMasAuditoria()) return;
    if (!!this.auditoriaDesde() !== !!this.auditoriaHasta() || (this.auditoriaDesde() && this.auditoriaDesde() > this.auditoriaHasta())) {
      this.errorAuditoria.set('Selecciona ambas fechas y comprueba que el inicio no sea posterior al fin.');
      return;
    }
    if (cargarMas && (!this.siguienteAuditoria() || this.filtrosAuditoriaPendientes())) return;
    if (cargarMas) this.cargandoMasAuditoria.set(true);
    else { this.loadingAuditoria.set(true); this.eventosAuditoria.set([]); this.siguienteAuditoria.set(null); }
    this.errorAuditoria.set('');
    const clave = this.claveFiltrosAuditoria();
    const params: Record<string, string> = {};
    if (this.filtroAuditoria() !== 'TODOS') params['tipo'] = this.filtroAuditoria();
    if (this.buscarAuditoria().trim()) params['buscar'] = this.buscarAuditoria().trim();
    if (this.auditoriaDesde()) { params['desde'] = this.auditoriaDesde(); params['hasta'] = this.auditoriaHasta(); }
    if (cargarMas) params['cursor'] = this.siguienteAuditoria()!;
    this.http.get<any>(`${this.baseUrl}/auditoria/consulta`, { params }).subscribe({
      next: res => {
        const nuevos = res.data?.eventos || [];
        this.eventosAuditoria.update(actual => cargarMas ? [...actual, ...nuevos.filter((e: any) => !actual.some(a => a.id === e.id))] : nuevos);
        this.siguienteAuditoria.set(res.data?.siguienteCursor || null);
        this.filtrosAuditoriaAplicados.set(clave);
        this.loadingAuditoria.set(false); this.cargandoMasAuditoria.set(false);
      },
      error: err => { this.errorAuditoria.set(err.error?.message || 'No se pudo cargar la actividad. Inténtalo nuevamente.'); this.loadingAuditoria.set(false); this.cargandoMasAuditoria.set(false); },
    });
  }

  limpiarFiltrosAuditoria() {
    this.filtroAuditoria.set('TODOS'); this.buscarAuditoria.set(''); this.auditoriaDesde.set(''); this.auditoriaHasta.set('');
    this.cargarAuditoria();
  }

  nombreEvento(tipo: string): string {
    return ({ APERTURA_CAJA: 'Apertura de caja', EGRESO_CAJA: 'Salida de efectivo', CIERRE_CAJA: 'Cierre de caja', COBRO_CAJA: 'Cobro registrado', CAMBIO_METODO_CON_QR: 'Cambio de pago con QR', LLAMADA_MESERO: 'Solicitud de atención', MESERO_ATENDIO: 'Mesa atendida', SOLICITUD_CUENTA: 'Cuenta solicitada', CUENTA_ENTREGADA: 'Cuenta entregada', COMANDA_REABIERTA: 'Comanda reabierta', CREACION_PEDIDO: 'Pedido registrado', ITEM_AGREGADO: 'Productos añadidos', STOCK_AGOTADO: 'Producto agotado', AJUSTE_STOCK: 'Disponibilidad actualizada', ASIGNACION_MESERO: 'Mesa asignada' } as Record<string, string>)[tipo] || (tipo || 'Evento').replaceAll('_', ' ');
  }

  categoriaEvento(tipo: string): string {
    if (['APERTURA_CAJA', 'EGRESO_CAJA', 'CIERRE_CAJA', 'COBRO_CAJA', 'CAMBIO_METODO_CON_QR'].includes(tipo)) return 'caja';
    if (['AJUSTE_STOCK', 'STOCK_AGOTADO'].includes(tipo)) return 'stock';
    if (['LLAMADA_MESERO', 'MESERO_ATENDIO', 'SOLICITUD_CUENTA', 'CUENTA_ENTREGADA', 'ASIGNACION_MESERO'].includes(tipo)) return 'salon';
    return 'pedido';
  }

  origenEvento(evento: any): string {
    if (evento.usuarioNombre) return evento.usuarioNombre;
    if (evento.canalOrigen === 'CLIENTE_DIGITAL') return 'Comensal';
    return evento.meseroResponsableNombre || 'No registrado';
  }

  // ── Apertura de Turno ──
  seleccionarFondoRapido(monto: number) {
    this.montoAperturaInput.set(monto);
    this.montoAperturaTexto.set(String(monto));
    this.aperturaError.set('');
  }

  onMontoAperturaInput(texto: string): void {
    this.montoAperturaTexto.set(texto);
    this.montoAperturaInput.set(interpretarMonto(texto));
    this.aperturaError.set(texto && interpretarMonto(texto) === null ? 'Ingresa el monto con hasta dos decimales, usando coma o punto.' : '');
  }

  onEgresoMontoInput(texto: string): void {
    this.egresoMontoTexto.set(texto);
    this.egresoMonto.set(interpretarMonto(texto));
    this.egresoError.set(texto && interpretarMonto(texto) === null ? 'Ingresa el monto con hasta dos decimales, usando coma o punto.' : '');
  }

  abrirTurno() {
    const monto = this.montoAperturaInput();
    if (monto === null || !Number.isFinite(monto) || monto < 0 || monto > 99999999.99 || Math.abs(Math.round(monto * 100) - monto * 100) > 1e-7) {
      this.aperturaError.set('Ingresa un fondo válido entre Bs. 0 y Bs. 99.999.999,99, con hasta dos decimales.');
      return;
    }

    this.isAbriendoCaja.set(true);
    this.aperturaError.set('');

    this.http.post<any>(`${this.baseUrl}/caja/abrir`, { montoApertura: monto }).subscribe({
      next: () => {
        this.isAbriendoCaja.set(false);
        this.montoAperturaInput.set(null);
        this.montoAperturaTexto.set('');
        this.cargarDatosCaja();
      },
      error: (err) => {
        this.isAbriendoCaja.set(false);
        this.aperturaError.set(err.error?.message || 'Error al abrir el turno de caja.');
      },
    });
  }

  // ── Salidas de Efectivo (Egresos) ──
  abrirEgresoModal() {
    this.egresoMonto.set(null);
    this.egresoMontoTexto.set('');
    this.egresoMotivo.set('');
    this.egresoAutoriza.set('');
    this.egresoError.set('');
    this.egresoModalOpen.set(true);
  }

  cerrarEgresoModal() {
    if (!this.isRegistrandoEgreso()) {
      this.egresoModalOpen.set(false);
    }
  }

  confirmarEgreso() {
    const monto = this.egresoMonto();
    const motivo = this.egresoMotivo().trim();
    const autoriza = this.egresoAutoriza().trim();

    if (!monto || !Number.isFinite(monto) || monto <= 0 || monto > 99999999.99 || Math.abs(Math.round(monto * 100) - monto * 100) > 1e-7) {
      this.egresoError.set('Ingresa un monto válido mayor a Bs. 0, con hasta dos decimales.');
      return;
    }

    if (!motivo) {
      this.egresoError.set('Debes ingresar el motivo o concepto del gasto.');
      return;
    }

    this.isRegistrandoEgreso.set(true);
    this.egresoError.set('');

    this.http.post<any>(`${this.baseUrl}/caja/egreso`, { monto, motivo, autoriza }).subscribe({
      next: () => {
        this.isRegistrandoEgreso.set(false);
        this.egresoModalOpen.set(false);
        this.cargarDatosCaja(true);
      },
      error: (err) => {
        this.isRegistrandoEgreso.set(false);
        this.egresoError.set(err.error?.message || 'Error al registrar la salida de dinero.');
      },
    });
  }

  // ── Arqueo & Cierre de Turno ──
  abrirCerrarCajaModal() {
    if (!this.activeCaja() || this.activeCaja().estado === 'CERRADA') return;
    this.montoCierreFisico.set(null);
    this.montoCierreTexto.set('');
    this.cierreError.set('');
    this.cierreExitosoResult.set(null);
    this.modoConteo.set('directo');
    this.limpiarCalculadora();
    this.cerrarCajaModalOpen.set(true);
  }

  setModoConteo(modo: 'directo' | 'calculadora') {
    if (modo === this.modoConteo()) return;
    this.modoConteo.set(modo);
    this.montoCierreFisico.set(null);
    this.montoCierreTexto.set('');
    this.limpiarCalculadora();
    this.cierreError.set('');
  }

  onMontoCierreInput(value: string) {
    this.montoCierreTexto.set(value);
    const monto = interpretarMonto(value);
    this.montoCierreFisico.set(monto);
    this.cierreError.set(value && monto === null ? 'Ingresa el monto con hasta dos decimales, usando coma o punto.' : '');
  }

  onBilleteInput(denom: keyof ReturnType<typeof this.conteoBilletes>, value: any) {
    const count = Number(value);
    if (String(value).trim() === '' || !Number.isSafeInteger(count) || count < 0 || count > 100000) {
      this.denominacionesInvalidas.add(denom);
      this.montoCierreFisico.set(null);
      this.cierreError.set('Ingresa cantidades enteras entre 0 y 100.000.');
      return;
    }
    this.denominacionesInvalidas.delete(denom);
    this.conteoBilletes.update((prev) => ({
      ...prev,
      [denom]: Math.max(0, count),
    }));
    this.montoCierreFisico.set(this.denominacionesInvalidas.size ? null : this.totalCalculadora());
    this.cierreError.set(this.denominacionesInvalidas.size ? 'Revisa las cantidades indicadas.' : '');
  }

  ajustarBillete(denom: keyof ReturnType<typeof this.conteoBilletes>, delta: number) {
    this.denominacionesInvalidas.delete(denom);
    this.conteoBilletes.update((prev) => ({
      ...prev,
      [denom]: Math.max(0, Math.min(100000, prev[denom] + delta)),
    }));
    this.montoCierreFisico.set(this.denominacionesInvalidas.size ? null : this.totalCalculadora());
    this.cierreError.set(this.denominacionesInvalidas.size ? 'Revisa las cantidades indicadas.' : '');
  }

  limpiarCalculadora() {
    this.denominacionesInvalidas.clear();
    this.conteoBilletes.set({
      b200: 0,
      b100: 0,
      b50: 0,
      b20: 0,
      b10: 0,
      m5: 0,
      m2: 0,
      m1: 0,
      m05: 0,
      m02: 0,
      m01: 0,
    });
    if (this.modoConteo() === 'calculadora') this.montoCierreFisico.set(null);
    this.cierreError.set('');
  }

  cerrarCajaModal() {
    if (!this.isCerrando()) {
      this.cerrarCajaModalOpen.set(false);
      this.cierreExitosoResult.set(null);
    }
  }

  confirmarCerrarCaja() {
    if (!this.activeCaja()) return;
    if (this.montoCierreFisico() === null || !Number.isFinite(this.montoCierreFisico()) || this.montoCierreFisico()! < 0 || this.montoCierreFisico()! > 99999999.99 || Math.abs(Math.round(this.montoCierreFisico()! * 100) - this.montoCierreFisico()! * 100) > 1e-7) {
      this.cierreError.set('Ingresa el efectivo contado, incluido cero si la gaveta está vacía.');
      return;
    }
    const cajaId = this.activeCaja().id;
    const monto = this.montoCierreFisico() ?? 0;
    const desglose = this.modoConteo() === 'calculadora' ? this.conteoBilletes() : undefined;

    this.isCerrando.set(true);
    this.cierreError.set('');

    this.http.post<any>(`${this.baseUrl}/caja/${cajaId}/cerrar`, {
      montoCierre: monto,
      desgloseBilletes: desglose,
    }).subscribe({
      next: (res) => {
        this.isCerrando.set(false);
        const result = res.data;
        this.cierreExitosoResult.set(result);
        this.datosTicketZ.set(result);
        this.activeCaja.set(null);
        this.cargarDatosCaja();
      },
      error: (err) => {
        this.isCerrando.set(false);
        this.cierreError.set(err.error?.message || 'Error al cerrar la caja');
      },
    });
  }

  // ── Ticket de Cierre Z Imprimible ──
  abrirTicketZ(cierre: any) {
    this.datosTicketZ.set(cierre);
    this.ticketZModalOpen.set(true);
  }

  cerrarTicketZ() {
    this.ticketZModalOpen.set(false);
  }

  imprimirTicketZ() {
    document.body.classList.add('imprimiendo-cierre');
    try { window.print(); } finally { document.body.classList.remove('imprimiendo-cierre'); }
  }

  // ── Visualización de Recibo / Comprobante ──
  verRecibo(transaccion: any) {
    this.datosComprobanteSelected.set(transaccion);
    this.verComprobanteModal.set(true);
  }

  cerrarReciboModal() {
    this.verComprobanteModal.set(false);
    this.datosComprobanteSelected.set(null);
  }

  // ── Filtros y Búsqueda ──
  onFiltroMetodoChange(val: string) {
    this.filtroMetodo.set(val);
  }

  onSearchInput(val: string) {
    this.searchQuery.set(val);
  }

  // ── Helpers Visuales ──
  getMetodoBadgeClass(metodo: string): string {
    switch (metodo) {
      case 'EFECTIVO': return 'badge-efectivo';
      case 'QR': return 'badge-qr';
      case 'TARJETA': return 'badge-tarjeta';
      default: return 'badge-default';
    }
  }

  getMetodoLabel(metodo: string): string {
    switch (metodo) {
      case 'EFECTIVO': return 'EFECTIVO';
      case 'QR': return 'QR';
      case 'TARJETA': return 'TARJETA';
      default: return metodo;
    }
  }

  formatearMesa(num: any): string {
    if (!num) return '-';
    const str = String(num).trim();
    if (str.toUpperCase().startsWith('M')) return str;
    const val = parseInt(str, 10);
    if (!isNaN(val)) {
      return val < 10 ? `M0${val}` : `M${val}`;
    }
    return str;
  }

  formatearFechaHora(fechaStr: string): string {
    if (!fechaStr) return '';
    const d = new Date(fechaStr);
    return d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase();
  }
}
