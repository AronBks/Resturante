// ============================================================
// IaComandaComponent — Chat Conversacional con Tukuy IA
// Peña Restaurant Tukuypaj — Cochabamba, Bolivia
// ============================================================

import {
  Component,
  OnInit,
  AfterViewChecked,
  inject,
  signal,
  computed,
  ViewChild,
  ElementRef,
  NgZone,
  OnDestroy,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink, Router } from '@angular/router';
import {
  TukuyIaService,
  MensajeChat,
  ItemComanda,
  resolverIdentificadorMesa,
  formatearMesaParaBackend,
  detectarIntencionMarchado,
} from '../../services/tukuy-ia.service';
import {
  CartaPublicaService,
  PlatoPublico,
  VariantePublica,
  resolverImagenLocal,
} from '../../services/carta-publica.service';
import { CarritoService } from '../../services/carrito.service';
import { SocketPublicoService } from '../../services/socket-publico.service';
import { LucideAngularModule } from 'lucide-angular';

interface ResultadoVoz {
  readonly isFinal: boolean;
  readonly [index: number]: { readonly transcript: string };
}
interface EventoResultadoVoz {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: ResultadoVoz };
}
interface ReconocimientoVoz {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((evento: EventoResultadoVoz) => void) | null;
  onerror: ((evento: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type ConstructorVoz = new () => ReconocimientoVoz;

@Component({
  selector: 'client-ia-comanda',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink, LucideAngularModule],
  templateUrl: './ia-comanda.component.html',
  styleUrls: ['./ia-comanda.component.scss'],
})
export class IaComandaComponent implements OnInit, AfterViewChecked, OnDestroy {
  private route = inject(ActivatedRoute);
  private router = inject(Router);
  tukuyIaService = inject(TukuyIaService);
  cartaService = inject(CartaPublicaService);
  carritoService = inject(CarritoService);
  private socketPublico = inject(SocketPublicoService);
  private zona = inject(NgZone);
  private reconocimiento: ReconocimientoVoz | null = null;
  private temporizadorVoz: ReturnType<typeof setTimeout> | null = null;
  private vozBase = '';
  private vozFinal = '';
  private temporizadorAviso: ReturnType<typeof setTimeout> | null = null;

  @ViewChild('chatContainer') chatContainer!: ElementRef<HTMLDivElement>;
  @ViewChild('inputRef') inputRef!: ElementRef<HTMLInputElement>;

  // ── Signals de Estado ──
  mesaId = signal<string>('mesa-1');
  mesaBackend = signal<string>('M01');
  mesaDisplay = signal<string>('1');

  mensajes = signal<MensajeChat[]>([]);
  cargando = signal<boolean>(false);
  marchando = signal<boolean>(false);
  inputTexto = signal<string>('');
  escuchando = signal(false);
  vozTemporal = signal('');
  avisoVoz = signal('');
  accionChat = signal<{ mensajeId: string; tipo: 'cuenta' | 'mesero' } | null>(null);
  toastMensaje = signal<string>('');
  toastAdvertencia = signal(false);
  iaDesconectada = signal<boolean>(false);
  modoLocalActivo = signal<boolean>(false);
  llamandoMesero = signal<boolean>(false);
  meseroLlamado = signal<boolean>(false);

  // Comanda sincronizada en vivo
  comandaItems = signal<ItemComanda[]>([]);
  totalComanda = computed(() =>
    this.comandaItems().reduce(
      (sum, item) => sum + item.precioUnitario * item.cantidad,
      0,
    ),
  );

  // Pedido activo consolidado en backend (PostgreSQL)
  pedidoActivoBackend = signal<any>(null);

  totalMostrar = computed(() => {
    const p = this.pedidoActivoBackend();
    if (p && p.total !== undefined && p.total !== null && p.total > 0) {
      return Number(p.total);
    }
    return this.totalComanda();
  });

  cantidadItemsActivos = computed(() => {
    const itemsCocina = this.pedidoActivoBackend()?.items?.length || 0;
    return itemsCocina + this.comandaItems().length;
  });

  mostrarTarjetaConfirmacion = signal<boolean>(false);
  pedidoConfirmadoExitoso = signal<boolean>(false);
  codigoPedidoExitoso = signal<string>('');
  drawerComandaAbierto = signal<boolean>(false);

  // ── Drawer de la Carta Interactiva ──
  drawerCartaAbierto = signal<boolean>(false);
  platoConsultaDuda = signal<PlatoPublico | null>(null);
  platoConsultaCategoria = signal<string>('');
  platoDetalleVista = signal<{ plato: PlatoPublico; categoriaNombre: string } | null>(null);
  cantidadDetalle = signal<number>(1);
  notaDetalle = signal<string>('');
  categoriaCartaSeleccionada = signal<number | null>(null);
  busquedaCarta = signal<string>('');
  soloDisponiblesCarta = signal<boolean>(false);
  varianteSeleccionada = signal<Record<string, VariantePublica>>({});

  readonly sugerenciasInicialesChat: { icono: string; etiqueta: string; accion: 'carta' | 'mensaje'; valor: string }[] = [
    { icono: 'book-open', etiqueta: 'Ver carta con fotos', accion: 'carta', valor: '' },
    { icono: 'sparkles', etiqueta: '¿Qué me recomiendas hoy?', accion: 'mensaje', valor: '¿Qué especialidad de la casa me recomiendas pedir hoy?' },
    { icono: 'users', etiqueta: 'Platos para compartir', accion: 'mensaje', valor: '¿Qué platos enteros me recomiendas para compartir en mesa?' },
    { icono: 'coffee', etiqueta: 'Bebidas y hervidos', accion: 'mensaje', valor: '¿Qué bebidas frías, cervezas y hervidos tienen disponibles?' },
  ];

  totalUnidadesBorrador = computed(() =>
    this.comandaItems().reduce((acc, item) => acc + item.cantidad, 0),
  );

  platosFiltradosCarta = computed(() => {
    const categorias = this.cartaService.categorias();
    const catId = this.categoriaCartaSeleccionada();
    const query = this.busquedaCarta().toLowerCase().trim();
    const ocultarAgotados = this.soloDisponiblesCarta();

    const resultado: { categoriaId: number; categoriaNombre: string; plato: PlatoPublico }[] = [];

    for (const cat of categorias) {
      if (catId !== null && cat.id !== catId) continue;
      for (const plato of cat.platos) {
        if (ocultarAgotados && (this.isAgotado(plato) || this.isFueraDeHorario(plato))) continue;
        if (query) {
          const matchNombre = plato.nombre.toLowerCase().includes(query);
          const matchDesc = plato.descripcion?.toLowerCase().includes(query) || false;
          const matchCat = cat.nombre.toLowerCase().includes(query);
          if (!matchNombre && !matchDesc && !matchCat) continue;
        }
        resultado.push({ categoriaId: cat.id, categoriaNombre: cat.nombre, plato });
      }
    }
    return resultado;
  });

  seccionesFiltradasCarta = computed(() => {
    const filtrados = this.platosFiltradosCarta();
    const mapa = new Map<number, { id: number; nombre: string; icono: string; items: { categoriaNombre: string; plato: PlatoPublico }[] }>();

    for (const entry of filtrados) {
      if (!mapa.has(entry.categoriaId)) {
        mapa.set(entry.categoriaId, {
          id: entry.categoriaId,
          nombre: entry.categoriaNombre,
          icono: this.getCategoriaIcono(entry.categoriaNombre),
          items: [],
        });
      }
      mapa.get(entry.categoriaId)!.items.push({
        categoriaNombre: entry.categoriaNombre,
        plato: entry.plato,
      });
    }
    return Array.from(mapa.values());
  });

  private shouldScroll = false;

  mostrarAviso(mensaje: string, duracion = 5000, advertencia = false): void {
    if (this.temporizadorAviso !== null) clearTimeout(this.temporizadorAviso);
    this.toastAdvertencia.set(advertencia || mensaje.includes('⚠️'));
    this.toastMensaje.set(mensaje);
    this.temporizadorAviso = setTimeout(() => this.cerrarAviso(), duracion);
  }

  cerrarAviso(): void {
    if (this.temporizadorAviso !== null) clearTimeout(this.temporizadorAviso);
    this.temporizadorAviso = null;
    this.toastMensaje.set('');
  }

  private constructorVoz(): ConstructorVoz | undefined {
    if (typeof window === 'undefined') return undefined;
    const navegador = window as unknown as { SpeechRecognition?: ConstructorVoz; webkitSpeechRecognition?: ConstructorVoz };
    return navegador.SpeechRecognition || navegador.webkitSpeechRecognition;
  }

  private limpiarTemporizadorVoz(): void {
    if (this.temporizadorVoz !== null) clearTimeout(this.temporizadorVoz);
    this.temporizadorVoz = null;
  }

  private cancelarReconocimiento(reconocimiento: ReconocimientoVoz): void {
    if (this.reconocimiento !== reconocimiento) return;
    this.reconocimiento = null;
    this.limpiarTemporizadorVoz();
    this.escuchando.set(false);
    this.vozTemporal.set('');
    try { reconocimiento.abort(); } catch { /* El navegador ya terminó la sesión. */ }
  }

  alternarVoz(): void {
    if (this.reconocimiento) {
      try { this.reconocimiento.stop(); } catch {
        this.cancelarReconocimiento(this.reconocimiento);
        this.avisoVoz.set('No se pudo terminar el dictado. Puedes intentarlo otra vez o escribir.');
      }
      return;
    }
    const Constructor = this.constructorVoz();
    if (!Constructor) {
      this.avisoVoz.set('Este navegador no admite el dictado. Puedes escribir tu mensaje o probar otro navegador.');
      return;
    }
    const reconocimiento = new Constructor();
    this.reconocimiento = reconocimiento;
    this.vozBase = this.inputTexto().trim();
    this.vozFinal = '';
    this.vozTemporal.set('');
    this.avisoVoz.set('');
    reconocimiento.lang = 'es-BO';
    reconocimiento.continuous = false;
    reconocimiento.interimResults = true;
    reconocimiento.onresult = (evento) => this.zona.run(() => {
      if (this.reconocimiento !== reconocimiento) return;
      let temporal = '';
      for (let i = evento.resultIndex; i < evento.results.length; i++) {
        const resultado = evento.results[i];
        const texto = resultado[0]?.transcript?.trim();
        if (!texto) continue;
        if (resultado.isFinal) this.vozFinal = [this.vozFinal, texto].filter(Boolean).join(' ');
        else temporal = [temporal, texto].filter(Boolean).join(' ');
      }
      this.inputTexto.set([this.vozBase, this.vozFinal].filter(Boolean).join(' '));
      this.vozTemporal.set(temporal);
    });
    reconocimiento.onerror = (evento) => this.zona.run(() => {
      if (this.reconocimiento !== reconocimiento) return;
      const mensajes: Record<string, string> = {
        'not-allowed': 'No se pudo usar el micrófono. Revisa el permiso en tu navegador.',
        'service-not-allowed': 'El navegador no permite el dictado en este dispositivo.',
        'audio-capture': 'No se encontró un micrófono disponible.',
        'network': typeof navigator !== 'undefined' && !navigator.onLine
          ? 'Tu dispositivo parece estar sin conexión. Revisa internet e inténtalo otra vez; también puedes escribir.'
          : 'El servicio de voz del navegador no respondió. Comprueba tu conexión o prueba en Chrome; también puedes escribir.',
        'no-speech': 'No escuchamos tu mensaje. Acércate al micrófono e inténtalo de nuevo.',
      };
      if (evento.error !== 'aborted') this.avisoVoz.set(mensajes[evento.error] || 'No se pudo completar el dictado. Puedes intentarlo otra vez o escribir.');
      this.cancelarReconocimiento(reconocimiento);
    });
    reconocimiento.onend = () => this.zona.run(() => {
      if (this.reconocimiento !== reconocimiento) return;
      this.reconocimiento = null;
      this.limpiarTemporizadorVoz();
      this.escuchando.set(false);
      this.vozTemporal.set('');
      if (this.vozFinal && !this.avisoVoz()) this.avisoVoz.set('Revisa el texto antes de enviarlo.');
      else if (!this.vozFinal && !this.avisoVoz()) this.avisoVoz.set('No se reconoció ningún mensaje. Puedes intentarlo otra vez o escribir.');
    });
    try {
      this.escuchando.set(true);
      reconocimiento.start();
      if (this.reconocimiento === reconocimiento) {
        this.temporizadorVoz = setTimeout(() => this.zona.run(() => {
          if (this.reconocimiento !== reconocimiento) return;
          this.cancelarReconocimiento(reconocimiento);
          this.avisoVoz.set('El dictado tardó demasiado. Inténtalo otra vez o escribe tu mensaje.');
        }), 30000);
      }
    } catch {
      this.reconocimiento = null;
      this.escuchando.set(false);
      this.avisoVoz.set('No se pudo iniciar el micrófono. Inténtalo de nuevo o escribe tu mensaje.');
    }
  }

  ngOnDestroy(): void {
    this.cerrarAviso();
    const reconocimiento = this.reconocimiento;
    if (reconocimiento) this.cancelarReconocimiento(reconocimiento);
  }

  ngOnInit(): void {
    // 1. Cargar el menú oficial si aún no está en memoria
    if (this.cartaService.categorias().length === 0) {
      this.cartaService.cargarCarta();
    }

    // 2. Resolver identificador de mesa
    let mesaParam = this.route.snapshot.queryParamMap.get('mesa');
    if (!mesaParam) {
      try {
        mesaParam = localStorage.getItem('tukuypaj_mesa_asignada');
      } catch (e) {
        console.warn('Error leyendo mesa de localStorage:', e);
      }
    }

    const n8nMesa = resolverIdentificadorMesa(mesaParam);
    const backendMesa = formatearMesaParaBackend(mesaParam);

    this.mesaId.set(n8nMesa);
    this.mesaBackend.set(backendMesa);

    // Número limpio para el cliente (ej: M01 -> 1, mesa-2 -> 2)
    let displayNum = mesaParam ? mesaParam.replace(/^(?:mesa[-_]?|m0*)/i, '') : '1';
    if (!displayNum || displayNum.toLowerCase().startsWith('m')) {
      displayNum = mesaParam?.replace(/\D+/g, '') || '1';
    }
    this.mesaDisplay.set(displayNum || '1');

    // Persistir mesa en localStorage para que todos los componentes (carrito, drawer, cierre) estén alineados
    try {
      localStorage.setItem('tukuypaj_mesa_asignada', backendMesa);
    } catch (e) {}

    // Sincronizar inmediatamente la comanda activa desde PostgreSQL
    this.sincronizarPedidoActivoBackend();

    // Suscribirse a WebSockets para sincronización bidireccional en tiempo real
    this.socketPublico.onEstadoPedidoActualizado().subscribe((evento) => {
      const mesaNormEvent = formatearMesaParaBackend(evento.mesaNumero);
      if (mesaNormEvent === this.mesaBackend()) {
        this.sincronizarPedidoActivoBackend();
      }
    });

    this.socketPublico.onStockActualizado().subscribe((stockEvt) => {
      // 1. Actualizar catálogo en memoria de la carta
      this.cartaService.actualizarStockPlato(stockEvt.platoId, stockEvt.stockActual, stockEvt.disponible);

      // 2. Ajustar o remover ítems en comanda draft si el stock cambió
      this.comandaItems.update((items) => {
        let huboAjuste = false;
        const actualizados = items
          .map((item) => {
            if (item.platoId === stockEvt.platoId && stockEvt.stockActual !== null && stockEvt.stockActual !== undefined) {
              if (stockEvt.stockActual <= 0) {
                huboAjuste = true;
                this.mostrarAviso(`"${item.nombre}" se agotó y se retiró de tu comanda.`, 7000, true);
                return null;
              } else if (item.cantidad > stockEvt.stockActual) {
                huboAjuste = true;
                this.mostrarAviso(`La cantidad de "${item.nombre}" se ajustó a ${stockEvt.stockActual} disponible(s).`, 7000, true);
                return { ...item, cantidad: stockEvt.stockActual };
              }
            }
            return item;
          })
          .filter(Boolean) as ItemComanda[];

        if (huboAjuste) {
          this.guardarEnSesion();
        }
        return actualizados;
      });
    });

    this.socketPublico.onPagoConfirmado().subscribe((evento) => {
      const mesaNormEvent = formatearMesaParaBackend(evento.mesaNumero);
      if (mesaNormEvent === this.mesaBackend()) {
        this.pedidoConfirmadoExitoso.set(false);
        this.codigoPedidoExitoso.set('');
        this.pedidoActivoBackend.set(null);
        this.comandaItems.set([]);
        this.carritoService.limpiarCarrito();

        // Limpiar inmediatamente el almacenamiento en sesión para que la próxima visita esté libre
        try {
          sessionStorage.removeItem(this.getStorageKey());
        } catch (e) {}

        const nroRecibo = evento.transaccion?.nroRecibo || 'Recibo Oficial';
        const totalPagado = evento.transaccion?.total || this.totalMostrar();

        const msgPago: MensajeChat = {
          id: `pago-${Date.now()}`,
          emisor: 'tukuy-ia',
          texto: `¡Muchas gracias por su visita! Su cuenta (Mesa ${this.mesaDisplay()}) ha sido cancelada con éxito en caja (**${nroRecibo}** por Bs. ${Number(totalPagado).toFixed(2)}).\n\n¡Esperamos que hayan disfrutado mucho de nuestra tradición gastronómica! Puede revisar y descargar su recibo oficial o volver a la carta cuando guste.`,
          timestamp: new Date(),
        };

        this.mensajes.update((lista) => [...lista, msgPago]);
        this.shouldScroll = true;
      }
    });

    // 3. Restaurar sesión previa si existe (para no perder el chat si navega o recarga durante una orden activa)
    const sesionRestaurada = this.recuperarDeSesion();
    if (!sesionRestaurada) {
      this.reiniciarChatParaNuevoComensal();
    }

    this.shouldScroll = true;
  }

  ngAfterViewChecked(): void {
    if (this.shouldScroll) {
      this.scrollToBottom();
      this.shouldScroll = false;
    }
  }

  /**
   * Sincroniza en tiempo real el pedido activo de la mesa desde PostgreSQL
   */
  sincronizarPedidoActivoBackend(): void {
    this.carritoService.consultarPedidoActivoMesa(this.mesaBackend()).subscribe({
      next: (pedidoActivo) => {
        if (pedidoActivo && pedidoActivo.id) {
          this.pedidoActivoBackend.set(pedidoActivo);
          this.pedidoConfirmadoExitoso.set(true);
          this.codigoPedidoExitoso.set(
            pedidoActivo.codigo || `CMD-${pedidoActivo.id.substring(0, 4).toUpperCase()}`
          );
        } else {
          this.pedidoActivoBackend.set(null);
          this.pedidoConfirmadoExitoso.set(false);
          this.codigoPedidoExitoso.set('');

          // Si en backend NO hay pedido activo (mesa libre o pagada en caja),
          // y en pantalla aún hay mensajes de una cuenta finalizada o comanda anterior ya cerrada,
          // reiniciar automáticamente para que el próximo comensal empiece en limpio
          const msgs = this.mensajes();
          const tieneSesionAnteriorCerrada = msgs.some(
            (m) =>
              m.id?.startsWith('pago-') ||
              m.id?.startsWith('done-') ||
              (m.texto && m.texto.includes('ha sido cancelada con éxito')),
          );

          if (tieneSesionAnteriorCerrada) {
            this.comandaItems.set([]);
            this.reiniciarChatParaNuevoComensal();
          } else {
            this.guardarEnSesion();
          }
        }
      },
      error: (err) => {
        console.warn('Error sincronizando comanda activa:', err);
      },
    });
  }

  formatEstado(estado?: string): string {
    if (!estado) return 'En preparación';
    switch (estado.toUpperCase()) {
      case 'ABIERTO':
        return 'En preparación';
      case 'EN_COCINA':
        return 'En cocina';
      case 'LISTO':
        return 'Listo para servir';
      case 'ENTREGADO':
        return 'Servido en mesa';
      default:
        return estado;
    }
  }

  formatEstadoItem(estadoItem?: string): string {
    if (!estadoItem) return 'Por Servir';
    switch (estadoItem.toUpperCase()) {
      case 'PENDIENTE':
        return 'Por Servir';
      case 'PREPARANDO':
        return 'En Cocina';
      case 'LISTO':
        return 'Listo';
      case 'ENTREGADO':
        return 'Servido';
      default:
        return 'Por Servir';
    }
  }

  /**
   * Envía mensaje a Tukuy IA (Backend NestJS + Gemini + Contingencia Local)
   * y sincroniza la comanda real del restaurante en vivo.
   */
  enviarMensaje(textoCustom?: string): void {
    if (this.escuchando()) return;
    const texto = (textoCustom || this.inputTexto()).trim();
    if (!texto || this.cargando() || this.marchando()) return;
    this.avisoVoz.set('');

    // 1. Agregar mensaje del cliente a la conversación
    const msgCliente: MensajeChat = {
      id: `client-${Date.now()}`,
      emisor: 'cliente',
      texto,
      timestamp: new Date(),
    };

    // Tomar únicamente el historial de la ronda actual (posterior al último pedido ya enviado a cocina)
    // para evitar que la IA vuelva a duplicar platos de rondas anteriores ya marchadas
    const todosMensajes = this.mensajes();
    let ultimoCorteIdx = -1;
    for (let i = todosMensajes.length - 1; i >= 0; i--) {
      const id = todosMensajes[i].id || '';
      if (id.startsWith('done-') || id.startsWith('pago-') || id.startsWith('init-')) {
        ultimoCorteIdx = i;
        break;
      }
    }
    const mensajesRondaActual =
      ultimoCorteIdx >= 0 ? todosMensajes.slice(ultimoCorteIdx + 1) : todosMensajes;

    const historialPrevio = mensajesRondaActual
      .slice(-10)
      .map((m) => ({
        rol: (m.emisor === 'cliente' ? 'usuario' : 'asistente') as 'usuario' | 'asistente',
        texto: m.texto,
      }));

    this.mensajes.update((lista) => [...lista, msgCliente]);
    this.guardarEnSesion();
    this.inputTexto.set('');
    this.accionChat.set(null);
    const intencionServicio = this.detectarConsultaServicio(texto);
    if (intencionServicio) {
      const id = `servicio-${Date.now()}`;
      const tienePendientes = this.comandaItems().length > 0;
      const respuesta = intencionServicio === 'cuenta'
        ? (tienePendientes
          ? 'Tienes productos pendientes de enviar a cocina. Revísalos en tu comanda antes de pedir la cuenta. Cuando estés listo, usa el botón para solicitarla.'
          : 'Para solicitar o revisar tu cuenta, toca el botón de abajo. La solicitud se enviará al personal desde esa pantalla.')
        : 'Si necesitas atención en tu mesa, puedes avisar al mesero con el botón de abajo.';
      this.mensajes.update((lista) => [...lista, { id, emisor: 'tukuy-ia', texto: respuesta, timestamp: new Date() }]);
      this.accionChat.set({ mensajeId: id, tipo: intencionServicio });
      this.guardarEnSesion();
      this.shouldScroll = true;
      return;
    }
    this.cargando.set(true);
    this.shouldScroll = true;

    const clientePidioMarchar = detectarIntencionMarchado(texto);
    const comandaPrevia = this.comandaItems();

    // 2. Consultar directamente al motor Tukuy IA del Backend
    this.tukuyIaService
      .interpretarConTukuyIA(texto, this.mesaId(), historialPrevio, comandaPrevia)
      .subscribe({
        next: (res) => {
          const respuestaLimpia = (
            res?.respuestaMesero ||
            '¡Con mucho gusto! Tu solicitud fue registrada.'
          ).trim();

          // Sincronizar la comanda borrador con los ítems validados contra PostgreSQL
          if (Array.isArray(res?.comandaActualizada)) {
            const todosPlatos = this.cartaService.categorias().flatMap((c) => c.platos);
            const itemsMapeados: ItemComanda[] = res.comandaActualizada
              .filter((item) => item && item.platoId && item.nombre)
              .map((item) => {
                const platoCatalogo = todosPlatos.find((p) => p.id === item.platoId);
                const cant = Number(item.cantidad);
                const precio = Number(item.precioUnitario);
                return {
                  platoId: item.platoId,
                  varianteId: item.varianteId || undefined,
                  nombre: item.nombre,
                  cantidad: Number.isFinite(cant) && cant > 0 ? Math.round(cant) : 1,
                  precioUnitario:
                    Number.isFinite(precio) && precio >= 0
                      ? precio
                      : Number(platoCatalogo?.precioVenta || 0),
                  notas: item.notas || '',
                  imagenUrl: platoCatalogo?.imagenUrl,
                  variantesDisponibles: item.variantes || platoCatalogo?.variantes,
                };
              });
            this.comandaItems.set(itemsMapeados);
          }

          const confirmaMarchado =
            res?.estadoConversacion === 'CONFIRMACION_FINAL' ||
            clientePidioMarchar ||
            detectarIntencionMarchado(respuestaLimpia);

          this.iaDesconectada.set(false);
          this.modoLocalActivo.set(res?.motor === 'local');

          // Si se confirma y hay ítems nuevos en borrador, marchar directo a cocina
          // y mostrar un único mensaje claro con el resumen exacto de esta ronda
          if (confirmaMarchado && this.comandaItems().length > 0) {
            this.cargando.set(false);
            this.marcharPedidoACocina();
            return;
          }

          const msgTukuy: MensajeChat = {
            id: `tukuy-${Date.now()}`,
            emisor: 'tukuy-ia',
            texto: respuestaLimpia,
            timestamp: new Date(),
            esConfirmacion: confirmaMarchado,
          };

          this.mensajes.update((lista) => [...lista, msgTukuy]);
          this.guardarEnSesion();
          this.cargando.set(false);
          this.shouldScroll = true;
        },
        error: (err) => {
          console.error('[Tukuy IA] Error conectando con el servidor:', err);
          this.iaDesconectada.set(true);

          const msgError: MensajeChat = {
            id: `err-${Date.now()}`,
            emisor: 'tukuy-ia',
            texto:
              'No pude comunicarme con el servidor en este momento. Puedes continuar ordenando desde nuestra Carta Digital o llamar a tu mesero para atención en mesa.',
            timestamp: new Date(),
          };

          this.mensajes.update((lista) => [...lista, msgError]);
          this.guardarEnSesion();
          this.cargando.set(false);
          this.shouldScroll = true;
        },
      });
  }

  irALaCarta(): void {
    this.router.navigate(['/carta'], {
      queryParams: { mesa: this.mesaId() },
    });
  }

  private detectarConsultaServicio(texto: string): 'cuenta' | 'mesero' | null {
    const normal = texto.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (/\b(cuenta|precuenta|pre cuenta)\b/.test(normal) && /\b(pedir|pido|quiero|quisiera|trae|traiga|traer|solicitar|solicito|dame|dar|ver|revisar|donde|esta|llega|llegara|pagar|pago|como|cuando|entregan)\b/.test(normal)) return 'cuenta';
    if (/\b(mesero|mesera|personal|camarero|camarera)\b/.test(normal) && /\b(llama|llamar|llamame|llamen|necesito|avisa|avisar|avisame|viene|venir|vendr[aá]|acerc|ayuda|atender|atiend|donde|cuando)\w*\b/.test(normal)) return 'mesero';
    return null;
  }

  llamarMeseroDesdeChat(): void {
    if (this.llamandoMesero() || this.meseroLlamado()) return;
    this.llamandoMesero.set(true);

    this.carritoService
      .llamarMesero(
        this.mesaId(),
        'Asistencia solicitada desde el chat',
      )
      .subscribe({
        next: () => {
          this.llamandoMesero.set(false);
          this.meseroLlamado.set(true);
          this.mostrarAviso('Avisamos al personal de tu mesa.', 5000);
        },
        error: () => {
          this.llamandoMesero.set(false);
          this.mostrarAviso('No se pudo avisar al personal. Inténtalo otra vez o solicita ayuda directamente.', 7000, true);
        },
      });
  }

  /**
   * Formatea texto Markdown para eliminar asteriscos y renderizar negrita y saltos de línea de forma elegante
   */
  formatearTexto(texto: string): string {
    if (!texto) return '';
    let html = texto
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    // Negritas: **texto** o __texto__
    html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__(.*?)__/g, '<strong>$1</strong>');

    // Cursivas: *texto*
    html = html.replace(/(^|[^\*])\*(?!\*)(.*?)\*(?!\*)/g, '$1<em>$2</em>');

    // Saltos de línea
    html = html.replace(/\n/g, '<br>');

    return html;
  }

  /**
   * Extrae platos y bebidas de un texto y actualiza la comanda
   */
  private actualizarComandaConTexto(texto: string): void {
    const categorias = this.cartaService.categorias();
    if (categorias.length > 0) {
      const comandaActualizada = this.tukuyIaService.extraerItemsDeTexto(
        texto,
        categorias,
        this.comandaItems(),
      );
      this.comandaItems.set(comandaActualizada);
    }
  }

  /**
   * Extrae notas culinarias (ej: "sin chorizo", "sin locoto", "poco picante", "bien cocido") y las adjunta al plato correspondiente
   */
  private actualizarNotasConTexto(texto: string): void {
    if (!texto || this.comandaItems().length === 0) return;
    const t = texto.toLowerCase().trim();

    // Extraer instrucción concisa (ej: "sin chorizo", "sin cebolla", "sin locoto")
    let notaCulinaria: string | null = null;
    const matchSin = t.match(/\bsin\s+(?:nada\s+de\s+)?([a-zñáéíóú]+(?:\s+[a-zñáéíóú]+)?)/i);
    if (matchSin) {
      const itemSin = matchSin[1].trim();
      const excluir = ['jarra', 'entero', 'medio', 'plato', 'porfa', 'por favor', 'duda', 'consulta'];
      if (!excluir.includes(itemSin)) {
        notaCulinaria = `sin ${itemSin}`;
      }
    } else if (t.includes('sin locoto')) {
      notaCulinaria = 'sin locoto';
    } else if (t.includes('sin picante')) {
      notaCulinaria = 'sin picante';
    } else if (t.includes('con poco locoto') || t.includes('poco picante')) {
      notaCulinaria = 'poco picante';
    } else if (t.includes('harto locoto')) {
      notaCulinaria = 'con harto locoto';
    } else if (t.includes('bien cocido')) {
      notaCulinaria = 'bien cocido';
    }

    if (notaCulinaria) {
      this.comandaItems.update((items) => {
        const copia = [...items];
        // Buscar el plato objetivo al que aplica
        let idxTarget = -1;
        for (let i = copia.length - 1; i >= 0; i--) {
          const itemNorm = copia[i].nombre.toLowerCase();
          if (
            t.includes(itemNorm) ||
            (itemNorm.includes('pique') && t.includes('pique')) ||
            (itemNorm.includes('charque') && t.includes('charque')) ||
            (itemNorm.includes('pamp') && t.includes('pamp'))
          ) {
            idxTarget = i;
            break;
          }
        }
        if (idxTarget === -1) {
          for (let i = copia.length - 1; i >= 0; i--) {
            const nom = (copia[i].nombre || '').toLowerCase();
            if (!nom.includes('hervido') && !nom.includes('coca')) {
              idxTarget = i;
              break;
            }
          }
          if (idxTarget === -1) idxTarget = copia.length - 1;
        }

        if (idxTarget >= 0) {
          copia[idxTarget] = { ...copia[idxTarget], notas: notaCulinaria! };
        }
        return copia;
      });
    }
  }

  /**
   * Envía la comanda formalmente a PostgreSQL y emite WebSockets para cocina y salón
   */
  marcharPedidoACocina(): void {
    if (this.comandaItems().length === 0 || this.marchando()) return;

    this.marchando.set(true);
    const itemsEnviadosResumen = this.comandaItems()
      .map((i) => `• ${i.cantidad}x **${i.nombre}**${i.notas ? ` _(${i.notas})_` : ''}`)
      .join('\n');

    this.tukuyIaService
      .confirmarPedidoEnCocina(this.mesaBackend(), this.comandaItems())
      .subscribe({
        next: (res) => {
          const pedido = res?.data ?? res;
          const codigo =
            pedido?.codigo ||
            (pedido?.id
              ? `CMD-${pedido.id.substring(0, 4).toUpperCase()}`
              : `CMD-${Math.floor(1000 + Math.random() * 9000)}`);

          this.marchando.set(false);
          this.mostrarTarjetaConfirmacion.set(false);
          this.pedidoConfirmadoExitoso.set(true);
          this.codigoPedidoExitoso.set(codigo);

          // Limpiar la ronda marchada para que futuros pedidos no la dupliquen
          this.comandaItems.set([]);

          // Sincronizar inmediatamente con PostgreSQL para consolidar el total real
          this.sincronizarPedidoActivoBackend();

          // Mensaje único y claro de confirmación con el detalle exacto enviado en esta ronda
          const msgExito: MensajeChat = {
            id: `done-${Date.now()}`,
            emisor: 'tukuy-ia',
            texto: `**¡Pedido enviado a cocina!**\n\nSe registró para la **Mesa ${this.mesaDisplay()}**:\n${itemsEnviadosResumen}\n\nNuestro equipo de cocina ya está preparando su orden. Si desea agregar algo más, solo indíquemelo. ¡Buen provecho!`,
            timestamp: new Date(),
          };

          this.mensajes.update((lista) => [...lista, msgExito]);
          this.guardarEnSesion();
          this.shouldScroll = true;
        },
        error: (err) => {
          this.marchando.set(false);
          console.error('Error marchando pedido a cocina:', err);

          const errorMsg =
            err.error?.message ||
            'Hubo un problema al registrar la comanda en cocina. Por favor intente nuevamente.';

          const msgErr: MensajeChat = {
            id: `err-marchado-${Date.now()}`,
            emisor: 'tukuy-ia',
            texto: `⚠️ **Aviso de Tukuy IA:** ${Array.isArray(errorMsg) ? errorMsg.join(', ') : errorMsg}`,
            timestamp: new Date(),
          };

          this.mensajes.update((lista) => [...lista, msgErr]);
          this.guardarEnSesion();
          this.shouldScroll = true;
        },
      });
  }

  /**
   * Modifica la cantidad de un ítem en la comanda
   */
  modificarCantidad(item: ItemComanda, delta: number): void {
    const platoReal = this.cartaService.categorias().flatMap((c) => c.platos).find((p) => p.id === item.platoId);
    if (delta > 0 && platoReal?.controlarStock && platoReal.stockActual !== null && platoReal.stockActual !== undefined) {
      if (item.cantidad >= platoReal.stockActual) {
        this.mostrarAviso(`⚠️ Solo quedan ${platoReal.stockActual} porciones disponibles de "${item.nombre}".`, 2600);
        return;
      }
    }

    this.comandaItems.update((items) => {
      return items
        .map((i) => {
          if (i.platoId === item.platoId && (i.varianteId || '') === (item.varianteId || '')) {
            const nuevaCant = i.cantidad + delta;
            return nuevaCant > 0 ? { ...i, cantidad: nuevaCant } : null;
          }
          return i;
        })
        .filter((i): i is ItemComanda => i !== null);
    });
    this.guardarEnSesion();
  }

  eliminarItem(item: ItemComanda): void {
    this.comandaItems.update((items) =>
      items.filter(
        (i) => !(i.platoId === item.platoId && (i.varianteId || '') === (item.varianteId || '')),
      ),
    );
    this.guardarEnSesion();
  }

  marcharDesdeCarta(): void {
    if (this.comandaItems().length === 0 || this.marchando()) return;
    this.drawerCartaAbierto.set(false);
    this.marcharPedidoACocina();
  }

  toggleDrawerComanda(): void {
    this.drawerComandaAbierto.update((v) => !v);
  }

  toggleDrawerCarta(): void {
    this.drawerCartaAbierto.update((v) => !v);
  }

  cerrarModalConfirmacion(): void {
    this.mostrarTarjetaConfirmacion.set(false);
  }

  // ── Métodos para interactuar con la Carta Digital dentro del Chat ──

  getVariantesPlato(plato: PlatoPublico): VariantePublica[] {
    if (!plato.variantes) return [];
    if (Array.isArray(plato.variantes)) return plato.variantes;
    try {
      if (typeof plato.variantes === 'string') {
        const parsed = JSON.parse(plato.variantes);
        return Array.isArray(parsed) ? parsed : [];
      }
    } catch (_) {}
    return [];
  }

  seleccionarVariante(platoId: string, variante: VariantePublica, event?: Event): void {
    if (event) event.stopPropagation();
    this.varianteSeleccionada.update((map) => ({
      ...map,
      [platoId]: variante,
    }));
  }

  getVarianteActual(plato: PlatoPublico): VariantePublica | undefined {
    const vars = this.getVariantesPlato(plato);
    if (vars.length === 0) return undefined;
    return this.varianteSeleccionada()[plato.id] || vars[0];
  }

  getPrecioPlato(plato: PlatoPublico): number {
    const v = this.getVarianteActual(plato);
    if (v && v.precio) return Number(v.precio);
    return Number(plato.precioVenta) || 0;
  }

  /**
   * Obtiene la URL local de la imagen del plato desde el servidor del restaurante
   */
  getPlatoImageUrl(plato: any): string {
    return resolverImagenLocal(plato?.nombre || '', plato?.imagenUrl);
  }

  /**
   * Pide el plato seleccionado a Tukuy IA directamente en el chat
   */
  pedirPlatoATukuyIA(plato: PlatoPublico, event?: Event): void {
    if (event) event.stopPropagation();
    const v = this.getVarianteActual(plato);
    const nombreVar = v ? ` (${v.nombre})` : '';
    const texto = `Tukuy IA, por favor anótame 1x ${plato.nombre}${nombreVar}`;
    this.drawerCartaAbierto.set(false);
    this.enviarMensaje(texto);
  }

  /**
   * Llena el campo de texto con el plato para que el comensal escriba una nota especial (ej: sin locoto)
   */
  escribirNotaPlato(plato: PlatoPublico, event?: Event): void {
    if (event) event.stopPropagation();
    const v = this.getVarianteActual(plato);
    const nombreVar = v ? ` ${v.nombre}` : '';
    this.inputTexto.set(`Tukuy IA, quiero 1x ${plato.nombre}${nombreVar}, `);
    this.drawerCartaAbierto.set(false);
    setTimeout(() => {
      if (this.inputRef?.nativeElement) {
        this.inputRef.nativeElement.focus();
      }
    }, 200);
  }

  /**
   * Agrega el plato con 1 clic al borrador de la comanda sin necesidad de chatear
   */
  agregarDirectoAComanda(plato: PlatoPublico, event?: Event): void {
    if (event) event.stopPropagation();

    if (this.isFueraDeHorario(plato)) {
      this.mostrarAviso(
        `"${plato.nombre}" se sirve únicamente en su horario de ${this.getTextoHorarioPlato(plato)}.`, 3000);
      return;
    }

    if (plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined) {
      if (plato.stockActual <= 0) {
        this.mostrarAviso(`"${plato.nombre}" está agotado en este momento.`, 5000, true);
        return;
      }
    }

    const v = this.getVarianteActual(plato);
    const nombre = v ? `${plato.nombre} (${v.nombre})` : plato.nombre;
    const precio = v ? Number(v.precio) : Number(plato.precioVenta);
    const varianteId = v?.id;

    let excede = false;
    this.comandaItems.update((items) => {
      const idx = items.findIndex(
        (i) => i.platoId === plato.id && (i.varianteId || '') === (varianteId || ''),
      );
      if (idx >= 0) {
        if (plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined) {
          if (items[idx].cantidad >= plato.stockActual) {
            excede = true;
            return items;
          }
        }
        const copia = [...items];
        copia[idx] = { ...copia[idx], cantidad: copia[idx].cantidad + 1 };
        return copia;
      } else {
        return [
          ...items,
          {
            platoId: plato.id,
            nombre,
            cantidad: 1,
            precioUnitario: precio,
            varianteId,
          },
        ];
      }
    });

    if (excede) {
      this.mostrarAviso(`⚠️ Solo quedan ${plato.stockActual} porciones disponibles de "${plato.nombre}".`, 2600);
      return;
    }

    this.guardarEnSesion();
    this.mostrarAviso(`¡${nombre} agregado a su comanda!`, 2600);
  }

  isAgotado(plato: PlatoPublico): boolean {
    if (plato.agotado === true) return true;
    if (plato.stockActual !== null && plato.stockActual !== undefined) {
      return plato.stockActual <= 0;
    }
    return false;
  }

  isFueraDeHorario(plato: PlatoPublico): boolean {
    if (plato.enHorario === false) return true;
    if (plato.disponibleAhora === false && !this.isAgotado(plato)) return true;
    if (plato.horaInicio) {
      const now = new Date();
      const ahoraMin = now.getHours() * 60 + now.getMinutes();
      const [hI, mI] = plato.horaInicio.split(':').map(Number);
      const inicioMin = hI * 60 + mI;
      const [hF, mF] = (plato.horaFin || '23:59').split(':').map(Number);
      const finMin = hF * 60 + mF;
      return !(ahoraMin >= inicioMin && ahoraMin <= finMin);
    }
    return false;
  }

  getTextoHorarioPlato(plato: PlatoPublico): string {
    if (!plato.horaInicio) return 'Todo el día';
    return `${plato.horaInicio} a ${plato.horaFin || '23:59'}`;
  }

  isPocasPorciones(plato: PlatoPublico): boolean {
    return !!(
      plato.controlarStock &&
      plato.stockActual !== null &&
      plato.stockActual !== undefined &&
      plato.stockActual > 0 &&
      plato.stockActual <= (plato.stockMinimo || 3)
    );
  }

  /**
   * Obtiene la cantidad que el cliente ya tiene en su comanda para este plato y variante activa
   */
  getCantidadEnComanda(plato: PlatoPublico): number {
    const v = this.getVarianteActual(plato);
    const varianteId = v?.id;
    const item = this.comandaItems().find(
      (i) => i.platoId === plato.id && (i.varianteId || '') === (varianteId || ''),
    );
    return item ? item.cantidad : 0;
  }

  /**
   * Cantidad específica de una variante concreta en la comanda borrador
   */
  getCantidadVarianteEnComanda(platoId: string, varianteId?: string): number {
    const item = this.comandaItems().find(
      (i) => i.platoId === platoId && (i.varianteId || '') === (varianteId || ''),
    );
    return item ? item.cantidad : 0;
  }

  /**
   * Cantidad total acumulada de un plato sumando todas sus variantes en la comanda
   */
  getCantidadTotalPlatoEnComanda(platoId: string): number {
    return this.comandaItems()
      .filter((i) => i.platoId === platoId)
      .reduce((sum, i) => sum + i.cantidad, 0);
  }

  getCategoriaIcono(nombreCategoria: string): string {
    const n = (nombreCategoria || '').toLowerCase();
    if (n.includes('caldo') || n.includes('sopa')) return 'soup';
    if (n.includes('cerveza') || n.includes('licor') || n.includes('bebida')) return 'beer';
    if (n.includes('hervido') || n.includes('cafe') || n.includes('infus')) return 'coffee';
    if (n.includes('gaseosa') || n.includes('jugo') || n.includes('refresco')) return 'wine';
    if (n.includes('plato') || n.includes('especial') || n.includes('carne')) return 'beef';
    return 'utensils';
  }

  esCategoriaBebida(nombreCategoria: string, nombrePlato = ''): boolean {
    const texto = `${nombreCategoria} ${nombrePlato}`.toLowerCase();
    return (
      texto.includes('gaseosa') ||
      texto.includes('jugo') ||
      texto.includes('hervido') ||
      texto.includes('cerveza') ||
      texto.includes('refresco') ||
      texto.includes('bebida') ||
      texto.includes('coca') ||
      texto.includes('fanta') ||
      texto.includes('sprite') ||
      texto.includes('huari') ||
      texto.includes('pacen')
    );
  }

  esCategoriaCaldo(nombreCategoria: string, nombrePlato = ''): boolean {
    const texto = `${nombreCategoria} ${nombrePlato}`.toLowerCase();
    return texto.includes('caldo') || texto.includes('sopa') || texto.includes('chanka') || texto.includes('kawi');
  }

  ejecutarSugerenciaInicial(sug: { accion: 'carta' | 'mensaje'; valor: string }): void {
    if (sug.accion === 'carta') {
      this.drawerCartaAbierto.set(true);
    } else if (sug.valor) {
      this.enviarMensaje(sug.valor);
    }
  }

  // ── Vista Rápida de Detalle / Visualización y Personalización del Plato ──

  abrirDetallePlato(plato: PlatoPublico, categoriaNombre: string, event?: Event): void {
    if (event) event.stopPropagation();
    this.platoDetalleVista.set({ plato, categoriaNombre });
    this.cantidadDetalle.set(1);
    this.notaDetalle.set('');
  }

  cerrarDetallePlato(): void {
    this.platoDetalleVista.set(null);
    this.cantidadDetalle.set(1);
    this.notaDetalle.set('');
  }

  ajustarCantidadDetalle(delta: number): void {
    const actual = this.platoDetalleVista();
    if (!actual) return;
    const nueva = this.cantidadDetalle() + delta;
    if (nueva < 1) return;

    const plato = actual.plato;
    const enComanda = this.getCantidadTotalPlatoEnComanda(plato.id);
    if (
      plato.controlarStock &&
      plato.stockActual !== null &&
      plato.stockActual !== undefined &&
      enComanda + nueva > plato.stockActual
    ) {
      this.mostrarAviso(`Solo quedan ${plato.stockActual} porciones disponibles de "${plato.nombre}".`, 2600);
      return;
    }
    this.cantidadDetalle.set(nueva);
  }

  getChipsNotaRapida(plato: PlatoPublico, categoriaNombre: string): string[] {
    if (this.esCategoriaBebida(categoriaNombre, plato.nombre)) {
      const n = plato.nombre.toLowerCase();
      if (n.includes('hervido')) {
        return ['Bien caliente', 'Con vasos para compartir'];
      }
      return ['Bien fría', 'Al tiempo (sin helar)', 'Con vasos para compartir'];
    }
    if (this.esCategoriaCaldo(categoriaNombre, plato.nombre)) {
      return ['Sin cebolla / verdura', 'Sin perejil', 'Bien caliente', 'Sin picante'];
    }
    return ['Sin locoto', 'Sin cebolla', 'Poco picante', 'Bien cocido', 'Platos para compartir'];
  }

  getPlaceholderNotaDetalle(plato: PlatoPublico, categoriaNombre: string): string {
    if (this.esCategoriaBebida(categoriaNombre, plato.nombre)) {
      const n = plato.nombre.toLowerCase();
      if (n.includes('hervido')) {
        return 'Otra indicación opcional (ej: bien caliente, vasos adicionales)...';
      }
      return 'Otra indicación opcional (ej: al tiempo, bien fría, cantidad de vasos)...';
    }
    if (this.esCategoriaCaldo(categoriaNombre, plato.nombre)) {
      return 'Otra indicación opcional (ej: sin perejil, sin cebolla, bien caliente)...';
    }
    return 'Otra indicación opcional (ej: sin tomate, poco jugoso, sin chorizo)...';
  }

  toggleChipNotaDetalle(chip: string): void {
    const actual = this.notaDetalle().trim();
    const partes = actual
      ? actual.split(',').map((p) => p.trim()).filter(Boolean)
      : [];
    const idx = partes.findIndex((p) => p.toLowerCase() === chip.toLowerCase());
    if (idx >= 0) {
      partes.splice(idx, 1);
    } else {
      partes.push(chip);
    }
    this.notaDetalle.set(partes.join(', '));
  }

  tieneChipNotaActivo(chip: string): boolean {
    const partes = this.notaDetalle()
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter(Boolean);
    return partes.includes(chip.toLowerCase());
  }

  confirmarAgregarDesdeDetalle(): void {
    const detalle = this.platoDetalleVista();
    if (!detalle) return;
    const { plato } = detalle;
    if (this.isAgotado(plato) || this.isFueraDeHorario(plato)) return;

    const cantAgregar = this.cantidadDetalle();
    const nota = this.notaDetalle().trim();
    const v = this.getVarianteActual(plato);
    const nombre = v ? `${plato.nombre} (${v.nombre})` : plato.nombre;
    const precio = v ? Number(v.precio) : Number(plato.precioVenta);
    const varianteId = v?.id;

    const totalActualPlato = this.getCantidadTotalPlatoEnComanda(plato.id);
    if (
      plato.controlarStock &&
      plato.stockActual !== null &&
      plato.stockActual !== undefined &&
      totalActualPlato + cantAgregar > plato.stockActual
    ) {
      this.mostrarAviso(`Solo quedan ${plato.stockActual} porciones disponibles de "${plato.nombre}".`, 2600);
      return;
    }

    this.comandaItems.update((items) => {
      const idx = items.findIndex(
        (i) =>
          i.platoId === plato.id &&
          (i.varianteId || '') === (varianteId || '') &&
          (i.notas || '') === nota,
      );
      if (idx >= 0) {
        const copia = [...items];
        copia[idx] = { ...copia[idx], cantidad: copia[idx].cantidad + cantAgregar };
        return copia;
      }
      return [
        ...items,
        {
          platoId: plato.id,
          nombre,
          cantidad: cantAgregar,
          precioUnitario: precio,
          varianteId,
          notas: nota || undefined,
        },
      ];
    });

    this.guardarEnSesion();
    this.cerrarDetallePlato();
    this.mostrarAviso(`${cantAgregar}x ${nombre} agregado a tu comanda`, 2400);
  }

  consultarDesdeDetalle(): void {
    const detalle = this.platoDetalleVista();
    if (!detalle) return;
    const { plato, categoriaNombre } = detalle;
    this.cerrarDetallePlato();
    this.abrirConsultarDuda(plato, undefined, categoriaNombre);
  }

  /**
   * Modifica la cantidad directamente desde la tarjeta de la carta
   */
  cambiarCantidadDesdeCarta(plato: PlatoPublico, delta: number, event?: Event): void {
    if (event) event.stopPropagation();
    const v = this.getVarianteActual(plato);
    const varianteId = v?.id;
    const item = this.comandaItems().find(
      (i) => i.platoId === plato.id && (i.varianteId || '') === (varianteId || ''),
    );

    if (item) {
      this.modificarCantidad(item, delta);
    } else if (delta > 0) {
      this.agregarDirectoAComanda(plato, event);
    }
  }

  /**
   * Abre el modal de consultas rápidas contextuales para resolver dudas con Tukuy IA sobre este ítem
   */
  abrirConsultarDuda(plato: PlatoPublico, event?: Event, categoriaNombre = ''): void {
    if (event) event.stopPropagation();
    if (!categoriaNombre) {
      const catEncontrada = this.cartaService
        .categorias()
        .find((c) => c.platos.some((p) => p.id === plato.id));
      categoriaNombre = catEncontrada?.nombre || '';
    }
    this.platoConsultaCategoria.set(categoriaNombre);
    this.platoConsultaDuda.set(plato);
  }

  cerrarConsultarDuda(): void {
    this.platoConsultaDuda.set(null);
    this.platoConsultaCategoria.set('');
  }

  /**
   * Genera preguntas inteligentes adaptadas al tipo real de producto (plato fuerte, caldo o bebida)
   */
  obtenerPreguntasContextualizadas(): {
    icono: string;
    titulo: string;
    subtitulo: string;
    pregunta: string;
    autoejecutar: boolean;
  }[] {
    const plato = this.platoConsultaDuda();
    const cat = this.platoConsultaCategoria();
    if (!plato) return [];

    if (this.esCategoriaBebida(cat, plato.nombre)) {
      const esHervido = plato.nombre.toLowerCase().includes('hervido');
      return [
        {
          icono: 'users',
          titulo: esHervido ? '¿Cuántos vasos rinde la jarra?' : '¿De qué tamaño o presentación es?',
          subtitulo: 'Conoce la capacidad exacta para tu mesa',
          pregunta: esHervido
            ? '¿Para cuántas personas o vasos rinde y qué sabores lleva?'
            : '¿De qué tamaño o mililitros es y para cuántas personas alcanza?',
          autoejecutar: true,
        },
        {
          icono: 'sparkles',
          titulo: esHervido ? '¿De qué frutas o sabores lo preparan?' : '¿La tienen bien fría o al tiempo?',
          subtitulo: esHervido ? 'Preparación tradicional de la casa' : 'Consulta temperatura de servicio',
          pregunta: esHervido
            ? '¿De qué sabores o frutas tradicionales preparan este hervido?'
            : '¿Pueden servírmela bien fría o también al tiempo sin helar?',
          autoejecutar: true,
        },
        {
          icono: 'utensils',
          titulo: '¿Con qué plato combina mejor?',
          subtitulo: 'Recomendación de acompañamiento',
          pregunta: '¿Con qué platos de la carta me recomiendas acompañar esta bebida?',
          autoejecutar: true,
        },
        {
          icono: 'pencil',
          titulo: 'Pedir con indicación especial',
          subtitulo: esHervido ? 'Ej: bien caliente, vasos para compartir' : 'Ej: al tiempo, bien fría, vasos para compartir',
          pregunta: 'Quiero pedirlo con esta indicación: ',
          autoejecutar: false,
        },
      ];
    }

    if (this.esCategoriaCaldo(cat, plato.nombre)) {
      return [
        {
          icono: 'soup',
          titulo: '¿Qué ingredientes y cortes trae?',
          subtitulo: 'Conoce la preparación y acompañamientos',
          pregunta: '¿Qué ingredientes exactos, presa y guarniciones trae este caldo?',
          autoejecutar: true,
        },
        {
          icono: 'flame',
          titulo: '¿Lleva picante en la cocción?',
          subtitulo: 'Verifica si el caldo es suave o picante',
          pregunta: '¿Este caldo lleva picante en su preparación o es suave?',
          autoejecutar: true,
        },
        {
          icono: 'clock',
          titulo: '¿Está disponible ahorita recién hecho?',
          subtitulo: 'Disponibilidad y horario en cocina',
          pregunta: '¿Tienen disponible este caldo en este momento y cuánto demora en salir?',
          autoejecutar: true,
        },
        {
          icono: 'pencil',
          titulo: 'Pedir con nota para cocina',
          subtitulo: 'Ej: sin cebolla, bien caliente, sin picante',
          pregunta: 'Quiero pedirlo pero con esta indicación: ',
          autoejecutar: false,
        },
      ];
    }

    // Platos tradicionales y especialidades
    const tieneVariantes = this.getVariantesPlato(plato).length > 1;
    return [
      {
        icono: 'users',
        titulo: tieneVariantes
          ? '¿Cuál es la diferencia entre Medio y Entero?'
          : '¿Para cuántas personas alcanza?',
        subtitulo: 'Consulta el tamaño real de la porción',
        pregunta: tieneVariantes
          ? '¿Para cuántas personas alcanza la porción Media frente a la Entera?'
          : '¿Para cuántas personas alcanza aproximadamente este plato?',
        autoejecutar: true,
      },
      {
        icono: 'utensils',
        titulo: '¿Qué guarniciones e ingredientes incluye?',
        subtitulo: 'Conoce carnes, papas, mote o ensalada',
        pregunta: '¿Qué ingredientes y guarniciones exactas trae este plato?',
        autoejecutar: true,
      },
      {
        icono: 'flame',
        titulo: '¿Tiene picante o locoto en la preparación?',
        subtitulo: 'Ideal si prefieres comer suave o sin picante',
        pregunta: '¿Es picante en su preparación o se puede pedir sin locoto / sin picante?',
        autoejecutar: true,
      },
      {
        icono: 'pencil',
        titulo: 'Pedir con nota especial para cocina',
        subtitulo: 'Ej: sin cebolla, poco picante, bien cocido',
        pregunta: 'Quiero pedirlo pero con esta nota especial: ',
        autoejecutar: false,
      },
    ];
  }

  /**
   * Envía o prepara una consulta sobre el plato a Tukuy IA
   */
  enviarConsultaTukuyIA(pregunta: string, autoejecutar = true): void {
    const plato = this.platoConsultaDuda();
    if (!plato) return;

    const v = this.getVarianteActual(plato);
    const nombreVar = v ? ` (${v.nombre})` : '';
    const textoMensaje = pregunta
      ? `Tukuy IA, sobre el ${plato.nombre}${nombreVar}: ${pregunta}`
      : `Tukuy IA, tengo una consulta sobre el ${plato.nombre}${nombreVar}: `;

    this.platoConsultaDuda.set(null);
    this.drawerCartaAbierto.set(false);

    if (autoejecutar && pregunta) {
      this.enviarMensaje(textoMensaje);
    } else {
      this.inputTexto.set(textoMensaje);
      setTimeout(() => {
        if (this.inputRef?.nativeElement) {
          this.inputRef.nativeElement.focus();
        }
      }, 200);
    }
  }

  // ── Persistencia en Sesión (evita perder conversación si el cliente sale y vuelve) ──

  private getStorageKey(): string {
    return `tukuypaj_chat_sesion_${this.mesaBackend()}`;
  }

  guardarEnSesion(): void {
    try {
      const data = {
        mensajes: this.mensajes(),
        comandaItems: this.comandaItems(),
        codigoPedidoExitoso: this.codigoPedidoExitoso(),
        pedidoConfirmadoExitoso: this.pedidoConfirmadoExitoso(),
      };
      sessionStorage.setItem(this.getStorageKey(), JSON.stringify(data));
    } catch (e) {
      console.warn('No se pudo guardar chat en sessionStorage:', e);
    }
  }

  recuperarDeSesion(): boolean {
    try {
      const raw = sessionStorage.getItem(this.getStorageKey());
      if (!raw) return false;
      const data = JSON.parse(raw);
      if (Array.isArray(data.mensajes) && data.mensajes.length > 0) {
        // Si el chat almacenado tiene mensajes de pago o la cuenta ya se liquidó, no restaurar historial viejo
        const tienePago = data.mensajes.some(
          (m: any) =>
            m.id?.startsWith('pago-') ||
            (typeof m.texto === 'string' && m.texto.includes('ha sido cancelada con éxito')),
        );
        if (tienePago) {
          sessionStorage.removeItem(this.getStorageKey());
          return false;
        }

        const parseados = data.mensajes.map((m: any) => ({
          ...m,
          emisor: m.emisor === 'cliente' ? 'cliente' : 'tukuy-ia',
          timestamp: m.timestamp ? new Date(m.timestamp) : new Date(),
        }));
        this.mensajes.set(parseados);
        if (Array.isArray(data.comandaItems)) {
          this.comandaItems.set(data.comandaItems);
        }
        if (data.codigoPedidoExitoso) {
          this.codigoPedidoExitoso.set(data.codigoPedidoExitoso);
        }
        if (data.pedidoConfirmadoExitoso) {
          this.pedidoConfirmadoExitoso.set(data.pedidoConfirmadoExitoso);
        }
        return true;
      }
    } catch (e) {
      console.warn('Error recuperando chat de sessionStorage:', e);
    }
    return false;
  }

  /**
   * Reinicia la atención para un nuevo comensal en la mesa.
   * Limpia almacenamiento en sesión, carrito, comanda en borrador y genera el saludo de bienvenida.
   */
  reiniciarChatParaNuevoComensal(): void {
    try {
      sessionStorage.removeItem(this.getStorageKey());
    } catch (e) {}

    this.comandaItems.set([]);
    this.pedidoActivoBackend.set(null);
    this.pedidoConfirmadoExitoso.set(false);
    this.codigoPedidoExitoso.set('');
    this.carritoService.limpiarCarrito();

    const hora = new Date().getHours();
    let saludoHora = '¡Buenas tardes!';
    if (hora >= 6 && hora < 12) saludoHora = '¡Buenos días!';
    else if (hora >= 19 || hora < 6) saludoHora = '¡Buenas noches!';

    this.mensajes.set([
      {
        id: `init-${Date.now()}`,
        emisor: 'tukuy-ia',
        texto:
          `${saludoHora} Bienvenido a **Peña Restaurant Tukuypaj**. Es un gusto atenderte en la **Mesa ${this.mesaDisplay()}**.\n\n` +
          `Soy **Tukuy IA**, tu asistente virtual gastronómico. Puedes explorar nuestra carta o indicarme directamente qué deseas ordenar o consultar hoy.`,
        timestamp: new Date(),
      },
    ]);
    this.guardarEnSesion();
    this.shouldScroll = true;
  }

  irAPagar(): void {
    const mesa = this.mesaBackend();
    this.router.navigate(['/cierre-cuenta'], {
      queryParams: { mesa },
    });
  }

  private scrollToBottom(): void {
    try {
      if (this.chatContainer?.nativeElement) {
        this.chatContainer.nativeElement.scrollTop =
          this.chatContainer.nativeElement.scrollHeight;
      }
    } catch (_) {}
  }

  getFoodEmoji(nombre: string): string {
    const n = (nombre || '').toLowerCase();
    if (n.includes('pique')) return '🥩';
    if (n.includes('charque')) return '🥩';
    if (n.includes('planch')) return '🍳';
    if (n.includes('coca') || n.includes('gaseosa') || n.includes('sprite') || n.includes('fanta') || n.includes('simba')) return '🥤';
    if (n.includes('cerveza') || n.includes('huari') || n.includes('pacen')) return '🍺';
    if (n.includes('caldo') || n.includes('kawi') || n.includes('rinon') || n.includes('chanka')) return '🍲';
    if (n.includes('hervido')) return '🍵';
    return '🍽️';
  }
}
