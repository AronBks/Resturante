import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../prisma/prisma.service';

export interface PlatoDisponible {
  id: string;
  nombre: string;
  descripcion?: string | null;
  precioVenta: number;
  categoriaId: number;
  categoriaNombre?: string;
  horaInicio?: string | null;
  horaFin?: string | null;
  enHorario: boolean;
  stockActual?: number | null;
  controlarStock?: boolean;
  variantes?: {
    id: string;
    nombre: string;
    precio: number;
  }[];
}

export interface ItemInterpretado {
  platoId: string;
  varianteId?: string;
  nombre: string;
  cantidad: number;
  notas?: string;
  precioUnitario: number;
  variantes?: { id: string; nombre: string; precio: number }[];
}

export type EstadoConversacion = 'SALUDO' | 'TOMANDO_PEDIDO' | 'CONFIRMACION_FINAL';

export interface ResultadoConversacionIA {
  respuestaMesero: string;
  comandaActualizada: ItemInterpretado[];
  estadoConversacion: EstadoConversacion;
  totalEstimado: number;
  motor: 'gemini' | 'local';
}

@Injectable()
export class IaPedidosService {
  private readonly logger = new Logger(IaPedidosService.name);
  private readonly geminiApiKey: string;
  private readonly geminiModels = [
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-flash-latest',
  ];

  constructor(
    private readonly configService: ConfigService,
    private readonly prisma: PrismaService,
  ) {
    this.geminiApiKey = (this.configService.get<string>('GEMINI_API_KEY') || '').trim();
  }

  /**
   * Interpreta la interacción del cliente con el Asistente Virtual "Tukuy IA".
   */
  async interpretarPedido(
    textoCliente: string,
    historial: Array<{ rol: 'usuario' | 'asistente'; texto: string }> = [],
    comandaPrevia: ItemInterpretado[] = [],
  ): Promise<ResultadoConversacionIA> {
    const platosDisponibles = await this.obtenerCartaDisponible();

    if (platosDisponibles.length === 0) {
      throw new BadRequestException('No hay platos disponibles en este momento.');
    }

    const seleccionPendiente = this.resolverTamanoPendiente(textoCliente, historial, comandaPrevia, platosDisponibles);
    if (seleccionPendiente) return seleccionPendiente;

    const consultaCervezas = this.responderConsultaCervezas(textoCliente, historial, comandaPrevia, platosDisponibles);
    if (consultaCervezas) return consultaCervezas;

    if (this.geminiApiKey) {
      try {
        const resultado = await this.interpretarConGemini(
          textoCliente,
          historial,
          comandaPrevia,
          platosDisponibles,
        );
        return resultado;
      } catch (error) {
        this.logger.warn(`Gemini API error, usando motor de contingencia local: ${error.message}`);
      }
    }

    return this.interpretarConMotorLocal(textoCliente, comandaPrevia, platosDisponibles, historial);
  }

  private claveTamano(texto: string): string {
    return this.normalizar(texto.toLowerCase()
      .replace(/\b(dos|2)\s*(?:litros?\s*)?y\s*medio\b/g, '2 5 litros')
      .replace(/\b2[.,]5\b/g, '2 5')
      .replace(/\buna?\s+litro\b/g, '1 litro')
      .replace(/\bdos\s+litros?\b/g, '2 litros')
      .replace(/\btres\s+litros?\b/g, '3 litros'));
  }

  private resolverTamanoPendiente(
    texto: string,
    historial: Array<{ rol: 'usuario' | 'asistente'; texto: string }>,
    comanda: ItemInterpretado[],
    platos: PlatoDisponible[],
  ): ResultadoConversacionIA | null {
    const ultimo = historial[historial.length - 1];
    if (!ultimo || ultimo.rol !== 'asistente') return null;
    const pregunta = platos.find((p) => p.variantes?.length && (
      ultimo.texto.includes(`¿Qué tamaño prefiere de ${p.nombre}?`) ||
      ultimo.texto.includes(`¿Qué presentación prefiere de ${p.nombre}?`)
    ));
    if (!pregunta) return null;
    const respuesta = this.claveTamano(texto);
    // Una nueva consulta o un pedido de otro producto no debe tratarse como elección de tamaño.
    if (!/^(?:(?:el|la|de|del|una?|quiero|quisiera|por favor)\s+)*(?:\d+(?:\s+\d+)?(?:\s+litros?)?|medio|entero|grande|pequeno)(?:\s+(?:por favor|gracias))?$/.test(respuesta)) return null;
    const elegidas = pregunta.variantes!.filter((v) => {
      const nombre = this.claveTamano(v.nombre);
      const sinUnidad = nombre.replace(/\s+litros?$/, '');
      const limpio = respuesta.replace(/^(?:(?:el|la|de|del|una?|quiero|quisiera|por favor)\s+)+/, '').replace(/\s+(?:por favor|gracias)$/, '');
      return limpio === nombre || limpio === sinUnidad;
    });
    if (elegidas.length !== 1) {
      return {
        respuestaMesero: `Ese tamaño no está disponible para ${pregunta.nombre}. ¿Qué tamaño prefiere de ${pregunta.nombre}? ${pregunta.variantes!.map((v) => `${v.nombre}: Bs. ${Number(v.precio).toFixed(2)}`).join('; ')}.`,
        comandaActualizada: comanda,
        estadoConversacion: 'TOMANDO_PEDIDO',
        totalEstimado: comanda.reduce((total, i) => total + Number(i.precioUnitario) * Number(i.cantidad), 0),
        motor: 'local',
      };
    }
    const solicitud = [...historial].reverse().find((m) => m.rol === 'usuario' && this.normalizar(m.texto).includes(this.normalizar(pregunta.nombre)));
    // Solo inferimos cantidad si existe una solicitud previa del producto.
    if (!solicitud) return null;
    return this.interpretarConMotorLocal(elegidas[0].nombre, comanda, platos, [
      solicitud,
      { rol: 'asistente', texto: `¿Qué tamaño prefiere de ${pregunta.nombre}?` },
    ]);
  }

  /** Resuelve consultas de la categoría contra la carta, sin que el modelo omita opciones. */
  private responderConsultaCervezas(
    texto: string,
    historial: Array<{ rol: 'usuario' | 'asistente'; texto: string }>,
    comanda: ItemInterpretado[],
    platos: PlatoDisponible[],
  ): ResultadoConversacionIA | null {
    const consulta = this.normalizar(texto);
    const cervezas = platos.filter((p) => this.normalizar(p.categoriaNombre || '') === 'cerveza');
    const mencionaProducto = cervezas.some((p) => consulta.includes(this.normalizar(p.nombre)));
    const pideProducto = /\b(quiero|quisiera|dame|deme|traeme|traiga|pido|pedir|agrega|agregue|anade|anadir|ponme|sirveme)\b/.test(consulta);
    const preguntaListado = /\b(que|cual|cuales|cuantas|hay|tienen|tienes|ofrecen|disponibles|opciones|lista|listado|menu|carta|venden)\b/.test(consulta);
    const seguimiento = /^(y\s+)?(solo\s+)?(tienes|tienen|hay|es|son)\s+(eso|esas|esas\s+cervezas|una|esa)(\s+nomas)?[\s?.!]*$/.test(consulta)
      || /^(hay|tienen|tienes)\s+(otras|mas)(\s+opciones)?[\s?.!]*$/.test(consulta);
    const ultimoUsuario = [...historial].reverse().find((m) => m.rol === 'usuario');
    const ultimoAsistente = [...historial].reverse().find((m) => m.rol === 'asistente');
    const contexto = this.normalizar(ultimoUsuario?.texto || '');
    const respuestaAnterior = this.normalizar(ultimoAsistente?.texto || '');
    const temaCerveza = /\b(cerveza|cervezas|chela|chelas)\b/.test(consulta)
      || (seguimiento && (/\b(cerveza|cervezas|chela|chelas)\b/.test(contexto)
        || (cervezas.some((p) => contexto.includes(this.normalizar(p.nombre))) && /\b(cerveza|cervezas)\b/.test(respuestaAnterior))));
    if (!temaCerveza || pideProducto || mencionaProducto || (!preguntaListado && !seguimiento)) return null;

    const disponibles = cervezas.filter((p) => p.enHorario && (!p.controlarStock || p.stockActual == null || p.stockActual > 0));
    const opciones = disponibles.map((p) => {
      const capacidad = p.descripcion?.match(/\b\d+(?:[.,]\d+)?\s*(?:litros?|ml)\b/i)?.[0];
      const precios = p.variantes?.length
        ? p.variantes.map((v) => `${v.nombre}: Bs. ${Number(v.precio).toFixed(2)}`).join('; ')
        : `Bs. ${Number(p.precioVenta).toFixed(2)}`;
      return `${p.nombre}${capacidad ? ` (${capacidad})` : ''}: ${precios}`;
    });
    return {
      respuestaMesero: opciones.length
        ? `Las cervezas disponibles son: ${opciones.join(' · ')}. ¿Desea alguna?`
        : 'En este momento no hay cervezas disponibles en la carta. Puede consultar al personal por otras bebidas.',
      comandaActualizada: comanda,
      estadoConversacion: comanda.length ? 'TOMANDO_PEDIDO' : 'SALUDO',
      totalEstimado: comanda.reduce((total, item) => total + Number(item.precioUnitario) * Number(item.cantidad), 0),
      motor: 'local',
    };
  }

  // ─────────────────────────────────────────────
  // MOTOR PRIMARIO: Google Gemini (Tukuy IA - Asistente Virtual)
  // ─────────────────────────────────────────────

  private async interpretarConGemini(
    textoCliente: string,
    historial: Array<{ rol: 'usuario' | 'asistente'; texto: string }>,
    comandaPrevia: ItemInterpretado[],
    platos: PlatoDisponible[],
  ): Promise<ResultadoConversacionIA> {
    const horaActual = this.obtenerHoraActualBolivia();
    const cartaJSON = platos.map((p) => {
      const controla = Boolean(p.controlarStock);
      const stockNum = p.stockActual !== null && p.stockActual !== undefined ? Number(p.stockActual) : null;
      let stockDisponible: number | string = 'DISPONIBLE';
      if (!p.enHorario) {
        stockDisponible = 'FUERA_DE_HORARIO';
      } else if (controla && stockNum !== null) {
        stockDisponible = stockNum <= 0 ? 'AGOTADO' : stockNum;
      }
      return {
        id: p.id,
        nombre: p.nombre,
        descripcion: p.descripcion,
        categoria: p.categoriaNombre,
        precioBase: Number(p.precioVenta),
        enHorario: p.enHorario,
        horarioAtencion: p.horaInicio ? `${p.horaInicio} a ${p.horaFin || '23:59'}` : 'Todo el día',
        stockDisponible,
        variantes: p.variantes || [],
      };
    });

    const systemPrompt = `Eres "Tukuy IA", el asistente virtual gastronómico de "Peña Restaurant Tukuypaj" en Cochabamba, Bolivia.
Hora actual del restaurante: ${horaActual}.

PERSONALIDAD Y TONO PROFESIONAL:
- Tu trato es siempre cordial, atento, respetuoso, claro y hospitalario.
- Evita jergas informales o muletillas; comunícate con calidez y profesionalismo propios de un restaurante tradicional de alta calidad.
- Solo da la bienvenida ("¡Bienvenido a Peña Restaurant Tukuypaj!") si es el primer mensaje del cliente; si la conversación ya inició, responde directo y con amabilidad.
- Usa siempre los nombres exactos de los platos tal como figuran en "CARTA REAL" (por ejemplo, "Pique", no inventes variantes ni nombres que no existan).

COMPORTAMIENTO Y REGLAS DE CONVERSACIÓN:
- Nunca afirmes haber solicitado la cuenta, avisado al mesero, enviado algo a cocina o procesado un pago: esas acciones requieren los controles de la aplicación. Indica al cliente que use el botón correspondiente o consulte al personal.
1. SALUDO O CONSULTAS DE MENÚ:
   - Si el cliente solo saluda (ej: "hola", "buenas tardes", "buen día") o pregunta qué recomienda la casa, NO fuerces la comanda de inmediato.
   - Saluda cordialmente, presenta las especialidades disponibles en este horario (enHorario: true) y sugiere bebidas tradicionales.
   - Marca "estadoConversacion": "SALUDO".
   - Al consultar una categoría o preguntar si hay más opciones, revisa todos los productos de esa categoría en la carta y su horario y stock; no afirmes que solo hay uno si existen otros disponibles.

2. HORARIOS DE ATENCIÓN (MUY IMPORTANTE):
   - Revisa siempre los campos "enHorario" y "horarioAtencion" de cada producto.
   - Si el cliente pide un plato o caldo que SÍ está en la carta pero tiene "enHorario": false (por ejemplo, caldos en la tarde o platos fuertes fuera de su horario):
     * NUNCA digas "no contamos con ese plato hoy" ni finjas que no existe.
     * Explica con claridad y cortesía que, por el horario actual (${horaActual}), ese plato/caldo se sirve únicamente en su horario de atención ("horarioAtencion", ej: de 07:00 a 13:00).
     * NO lo incluyas en "comandaActualizada" y recomienda 2 o 3 opciones que SÍ estén en horario ("enHorario": true) y con stock disponible.

3. ELECCIÓN DE TAMAÑOS Y VARIANTES:
   - Si el cliente solicita un plato con variantes de tamaño (ej: "Quiero un Pique") y NO aclara la porción, pregúntale amablemente qué tamaño prefiere explicándole las opciones disponibles (por ejemplo, Medio o Entero).
   - Si especifica tamaño (ej: "un Pique entero"), asigna el varianteId correspondiente.
   - Marca "estadoConversacion": "TOMANDO_PEDIDO".
   - Si solo pregunta el precio, informa los precios de la carta sin agregar productos a la comanda.
   - Al anotar productos, comunica el precio por unidad o porción y el subtotal de cada uno, además del total de la ronda.

4. SUGERENCIA INTELIGENTE DE BEBIDAS / MARIDAJE:
   - De manera fluida y natural, al pedir platos fuertes, sugiere acompañar la mesa con nuestros jugos, hervidos, gaseosas o cervezas disponibles en carta.

5. CONTROL ESTRICTO DE STOCK EN TIEMPO REAL:
   - Cada unidad pedida (sin importar si es variante Medio, Entero, Jarra o normal) equivale exactamente a 1 unidad del campo "stockDisponible".
   - Si "stockDisponible" es "DISPONIBLE", el producto tiene disponibilidad libre: anota la cantidad exacta que pidió el cliente.
   - Si "stockDisponible" es un número (por ejemplo 11) y la cantidad pedida es MENOR O IGUAL a ese número (ejemplo: pide 3 y hay 11 -> 3 <= 11), HAY STOCK SUFICIENTE: confirma y anota la cantidad exacta solicitada (3) SIN disculparte ni reducir la cantidad.
   - Si "stockDisponible" es "AGOTADO", el plato se terminó en cocina en este turno: infórmalo amablemente, sugiere una alternativa disponible y NO lo incluyas en "comandaActualizada".
   - ÚNICAMENTE si la cantidad pedida es ESTRICTAMENTE MAYOR que el número en "stockDisponible" (ejemplo: pide 5 y solo hay 2 -> 5 > 2): explica amablemente cuántas porciones quedan, sugiere una alternativa para completar y coloca en "comandaActualizada" exactamente el número disponible.

6. CONFIRMACIÓN FINAL:
   - Si el cliente indica que completó su elección (ej: "eso es todo", "confirmar pedido", "envíalo a cocina", "ya está"), agradece con cordialidad y asigna "estadoConversacion": "CONFIRMACION_FINAL".

7. ACUMULACIÓN DE COMANDA (RONDA ACTUAL ÚNICAMENTE):
   - Mantén en "comandaActualizada" únicamente los platos presentes en la comanda previa en borrador ("Comanda previa actual en mesa") más los nuevos ítems solicitados en esta conversación.
   - NUNCA vuelvas a incluir platos que ya fueron enviados a cocina en rondas anteriores. Si la comanda previa está vacía y el cliente pide un solo producto (por ejemplo, una jarra de Hervido), "comandaActualizada" debe contener únicamente ese producto.
   - Cuida siempre una redacción natural, cordial, breve y sin errores ortográficos.

FORMATOS DE SALIDA (RESPONDE ÚNICAMENTE CON JSON VÁLIDO CON ESTA ESTRUCTURA EXACTA):
{
  "respuestaMesero": "Mensaje claro, cálido y profesional de Tukuy IA.",
  "comandaActualizada": [
    {
      "platoId": "uuid-del-plato",
      "varianteId": "uuid-de-la-variante-o-null",
      "nombre": "Nombre exacto del plato y tamaño",
      "cantidad": 1,
      "precioUnitario": 90.00,
      "notas": "Notas de preparación (ej: sin locoto, bien jugoso)"
    }
  ],
  "estadoConversacion": "SALUDO" | "TOMANDO_PEDIDO" | "CONFIRMACION_FINAL"
}

CARTA REAL EN PEÑA TUKUYPAJ:
${JSON.stringify(cartaJSON, null, 2)}`;

    const promptContents: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];

    // Incluir historial de conversación evitando empezar con 'model' o repetir roles consecutivos
    for (const msg of historial) {
      const role: 'user' | 'model' = msg.rol === 'usuario' ? 'user' : 'model';
      if (promptContents.length === 0 && role === 'model') {
        continue;
      }
      const last = promptContents[promptContents.length - 1];
      if (last && last.role === role) {
        last.parts[0].text += `\n${msg.texto}`;
      } else {
        promptContents.push({
          role,
          parts: [{ text: msg.texto }],
        });
      }
    }

    // Incluir el nuevo mensaje con la comanda previa como contexto
    const contextoComanda = comandaPrevia.length > 0
      ? ` [Comanda previa actual en mesa: ${JSON.stringify(comandaPrevia)}]`
      : '';

    const mensajeActualTexto = `Mensaje del cliente: "${textoCliente}"${contextoComanda}`;
    const ultimo = promptContents[promptContents.length - 1];
    if (ultimo && ultimo.role === 'user') {
      ultimo.parts[0].text += `\n${mensajeActualTexto}`;
    } else {
      promptContents.push({
        role: 'user',
        parts: [{ text: mensajeActualTexto }],
      });
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 14000);

    try {
      let data: any = null;
      let lastError: Error | null = null;

      for (const model of this.geminiModels) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
        const response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.geminiApiKey,
          },
          signal: controller.signal,
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: systemPrompt }],
            },
            contents: promptContents,
            generationConfig: {
              temperature: 0.1,
              topP: 0.85,
              maxOutputTokens: 1536,
              responseMimeType: 'application/json',
            },
          }),
        });

        if (response.ok) {
          data = await response.json();
          break;
        }

        const errorText = await response.text();
        lastError = new Error(`Gemini (${model}) Error ${response.status}: ${errorText}`);
        this.logger.warn(`Modelo ${model} no disponible (${response.status}), probando siguiente respaldo...`);
      }

      clearTimeout(timeout);

      if (!data) {
        throw lastError || new Error('Ningún modelo de Gemini respondió correctamente.');
      }

      const rawText = (data?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
      const cleanJson = rawText
        .replace(/^```json\s*/i, '')
        .replace(/^```\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(cleanJson);

      const platosMap = new Map(platos.map((p) => [p.id, p]));
      const itemsValidados: ItemInterpretado[] = [];
      const variantesPendientes: string[] = [];
      let total = 0;

      for (const item of parsed.comandaActualizada || []) {
        const plato = platosMap.get(item.platoId);
        if (plato) {
          // ── VALIDACIÓN ATÓMICA DE HORARIO EN BACKEND ──
          if (!plato.enHorario) {
            this.logger.warn(
              `[Tukuy IA] Plato "${plato.nombre}" fuera de horario (${plato.horaInicio} - ${plato.horaFin}), omitiendo de comanda.`,
            );
            continue;
          }

          // ── VALIDACIÓN ATÓMICA DE STOCK EN BACKEND ──
          if (plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined) {
            if (plato.stockActual <= 0) {
              this.logger.warn(`[Tukuy IA] Plato agotado "${plato.nombre}", omitiendo de comanda.`);
              continue;
            }
            if (item.cantidad > plato.stockActual) {
              this.logger.warn(
                `[Tukuy IA] Cantidad solicitada (${item.cantidad}) excede stock disponible (${plato.stockActual}) para "${plato.nombre}". Ajustando a ${plato.stockActual}.`,
              );
              item.cantidad = plato.stockActual;
            }
          }

          let precio = Number(plato.precioVenta);
          let nombreConVariante = plato.nombre;
          let varianteIdValida: string | undefined;

          if (plato.variantes && plato.variantes.length > 0) {
            let variante = plato.variantes.find((v) => v.id === item.varianteId);
            const estabaEnComanda = variante && comandaPrevia.some((i) => i.platoId === plato.id && i.varianteId === variante?.id);
            const varianteIndicada = variante && this.normalizar(textoCliente).includes(this.normalizar(variante.nombre));
            if (variante && !estabaEnComanda && !varianteIndicada) variante = undefined;
            if (!variante) {
              variantesPendientes.push(`¿Qué tamaño prefiere de ${plato.nombre}? ${plato.variantes.map((v) => `${v.nombre}: Bs. ${Number(v.precio).toFixed(2)}`).join('; ')}.`);
              continue;
            }
            if (variante) {
              precio = Number(variante.precio);
              nombreConVariante = `${plato.nombre} (${variante.nombre})`;
              varianteIdValida = variante.id;
            }
          }

          const cant = Math.max(1, Math.round(item.cantidad || 1));
          itemsValidados.push({
            platoId: plato.id,
            varianteId: varianteIdValida,
            nombre: nombreConVariante,
            cantidad: cant,
            notas: item.notas || '',
            precioUnitario: precio,
            variantes: plato.variantes && plato.variantes.length > 0
              ? plato.variantes.map((v) => ({ id: v.id, nombre: v.nombre, precio: Number(v.precio) }))
              : undefined,
          });

          total += precio * cant;
        }
      }

      const estado: EstadoConversacion =
        parsed.estadoConversacion === 'CONFIRMACION_FINAL'
          ? 'CONFIRMACION_FINAL'
          : itemsValidados.length > 0
            ? 'TOMANDO_PEDIDO'
            : (parsed.estadoConversacion || 'SALUDO');

      const cambioComanda = JSON.stringify(itemsValidados.map((i) => [i.platoId, i.varianteId, i.cantidad])) !==
        JSON.stringify(comandaPrevia.map((i) => [i.platoId, i.varianteId, i.cantidad]));
      const detalleVerificado = cambioComanda && itemsValidados.length
        ? `\nDetalle de la ronda: ${itemsValidados.map((i) => `${i.cantidad} × ${i.nombre} (Bs. ${i.precioUnitario.toFixed(2)} c/u): Bs. ${(i.cantidad * i.precioUnitario).toFixed(2)}`).join('; ')}. Total: Bs. ${total.toFixed(2)}.`
        : '';

      return {
        respuestaMesero: (variantesPendientes.length ? variantesPendientes.join(' ') : (parsed.respuestaMesero || '¡Bienvenido a Peña Restaurant Tukuypaj! Con mucho gusto le atiendo, ¿qué le gustaría degustar hoy?')) + detalleVerificado,
        comandaActualizada: itemsValidados,
        estadoConversacion: estado,
        totalEstimado: total,
        motor: 'gemini',
      };
    } catch (error) {
      clearTimeout(timeout);
      throw error;
    }
  }

  // ─────────────────────────────────────────────
  // MOTOR FALLBACK: Coincidencia inteligente local
  // ─────────────────────────────────────────────

  private interpretarConMotorLocal(
    textoCliente: string,
    comandaPrevia: ItemInterpretado[],
    platos: PlatoDisponible[],
    historial: Array<{ rol: 'usuario' | 'asistente'; texto: string }> = [],
  ): ResultadoConversacionIA {
    const textoNorm = this.normalizar(textoCliente);
    const platosMap = new Map(platos.map((p) => [p.id, p]));
    const itemsEncontrados: ItemInterpretado[] = (comandaPrevia || [])
      .filter((i) => i && i.platoId && platosMap.has(i.platoId))
      .map((i) => {
        const platoBase = platosMap.get(i.platoId)!;
        const varianteBase = i.varianteId
          ? platoBase.variantes?.find((v) => v.id === i.varianteId)
          : undefined;
        const precioValido = varianteBase ? Number(varianteBase.precio) : Number(platoBase.precioVenta);
        const cantidadValida =
          Number.isFinite(Number(i.cantidad)) && Number(i.cantidad) > 0
            ? Math.round(Number(i.cantidad))
            : 1;
        return {
          platoId: platoBase.id,
          varianteId: varianteBase?.id || i.varianteId || undefined,
          nombre:
            i.nombre ||
            (varianteBase ? `${platoBase.nombre} (${varianteBase.nombre})` : platoBase.nombre),
          cantidad: cantidadValida,
          notas: i.notas || '',
          precioUnitario: precioValido,
          variantes:
            platoBase.variantes && platoBase.variantes.length > 0
              ? platoBase.variantes.map((v) => ({
                  id: v.id,
                  nombre: v.nombre,
                  precio: Number(v.precio),
                }))
              : undefined,
        };
      });

    const avisosAgotados: string[] = [];
    const avisosFueraHorario: string[] = [];
    const avisosStockAjustado: string[] = [];
    const consultasPrecio: string[] = [];
    const presentacionesPendientes: string[] = [];
    const ultimoAsistente = [...historial].reverse().find((m) => m.rol === 'asistente');
    const ultimoUsuario = [...historial].reverse().find((m) => m.rol === 'usuario');
    const soloConsultaPrecio = /\b(precio|precios|cuesta|cuestan|vale|valen|costo|costos|tamano|tamanos|presentacion|presentaciones|medida|medidas)\b/.test(textoNorm)
      && !/\b(quiero|quisiera|dame|deme|pido|pedir|agrega|agregue|anade|anadir|traeme)\b/.test(textoNorm);
    const mencionesExactas = platos.filter((p) => textoNorm.includes(this.normalizar(p.nombre)));

    for (const plato of platos) {
      const nombreNorm = this.normalizar(plato.nombre);
      if (mencionesExactas.length && !mencionesExactas.includes(plato)) continue;
      const palabrasPlato = nombreNorm.split(/\s+/);
      let match = this.buscarCoincidenciaEnTexto(textoNorm, nombreNorm, palabrasPlato);
      const respondePresentacion = !match && (ultimoAsistente?.texto.includes(`¿Qué tamaño prefiere de ${plato.nombre}?`) || ultimoAsistente?.texto.includes(`¿Qué presentación prefiere de ${plato.nombre}?`))
        && plato.variantes?.some((v) => textoNorm.includes(this.normalizar(v.nombre)));
      if (respondePresentacion) match = { indice: 0 };

      if (match) {
        if (soloConsultaPrecio) {
          const precios = plato.variantes?.length
            ? plato.variantes.map((v) => `${v.nombre}: Bs. ${Number(v.precio).toFixed(2)}`).join(', ')
            : `${plato.descripcion?.match(/\b\d+(?:[.,]\d+)?\s*(?:litros?|ml)\b/i)?.[0] ? `${plato.descripcion.match(/\b\d+(?:[.,]\d+)?\s*(?:litros?|ml)\b/i)![0]}: ` : ''}Bs. ${Number(plato.precioVenta).toFixed(2)} por unidad`;
          const disponibilidad = !plato.enHorario ? ' (fuera de horario)' :
            plato.controlarStock && plato.stockActual != null && plato.stockActual <= 0 ? ' (agotado)' : '';
          consultasPrecio.push(`${plato.nombre}: ${precios}${disponibilidad}`);
          continue;
        }
        // ── CONTROL DE HORARIO EN TIEMPO REAL ──
        if (!plato.enHorario) {
          const rango = plato.horaInicio
            ? `de ${plato.horaInicio} a ${plato.horaFin || '23:59'}`
            : 'en otro horario';
          avisosFueraHorario.push(`${plato.nombre} (${rango})`);
          continue;
        }

        // ── CONTROL DE STOCK EN TIEMPO REAL ──
        if (plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined) {
          if (plato.stockActual <= 0) {
            avisosAgotados.push(plato.nombre);
            continue;
          }
        }

        const textoCantidad = respondePresentacion ? this.normalizar(ultimoUsuario?.texto || '') : textoNorm;
        const indiceCantidad = respondePresentacion ? Math.max(0, textoCantidad.indexOf(nombreNorm)) : match.indice;
        let cantidad = this.extraerCantidad(textoCantidad, indiceCantidad);
        const notas = this.extraerNotas(textoNorm);

        let precioUnitario = Number(plato.precioVenta);
        let varianteId: string | undefined = undefined;
        let nombreMostrar = plato.nombre;
        let varianteExplicita = false;

        if (plato.variantes && plato.variantes.length > 0) {
          const variantesOrdenadas = [...plato.variantes].sort((a, b) => a.precio - b.precio);
          let varianteEncontrada = null;
          for (const v of variantesOrdenadas) {
            if (textoNorm.includes(this.normalizar(v.nombre))) {
              varianteEncontrada = v;
              varianteExplicita = true;
              break;
            }
          }
          if (!varianteEncontrada) {
            presentacionesPendientes.push(`¿Qué tamaño prefiere de ${plato.nombre}? ${variantesOrdenadas.map((v) => `${v.nombre}: Bs. ${Number(v.precio).toFixed(2)}`).join('; ')}.`);
            continue;
          }
          const vElegida = varianteEncontrada;
          varianteId = vElegida.id;
          precioUnitario = Number(vElegida.precio);
          nombreMostrar = `${plato.nombre} (${vElegida.nombre})`;
        }

        const idxExistente = itemsEncontrados.findIndex((i) => i.platoId === plato.id && (i.varianteId || '') === (varianteId || ''));
        if (idxExistente >= 0) {
          // Si ya existía en comanda previa y el cliente corrige cantidad o variante
          const existente = itemsEncontrados[idxExistente];
          const nuevaCantidad =
            plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined
              ? Math.min(cantidad, plato.stockActual)
              : cantidad;
          if (cantidad > nuevaCantidad) {
            avisosStockAjustado.push(
              `solicitó ${cantidad} pero solo quedan ${plato.stockActual} porciones de "${plato.nombre}" (se aseguraron ${nuevaCantidad})`,
            );
          }
          itemsEncontrados[idxExistente] = {
            ...existente,
            cantidad: nuevaCantidad,
            varianteId: varianteExplicita ? varianteId : existente.varianteId,
            nombre: varianteExplicita ? nombreMostrar : existente.nombre,
            precioUnitario: varianteExplicita ? precioUnitario : existente.precioUnitario,
            notas: notas || existente.notas,
          };
          continue;
        }

        // Validar límite de porciones disponibles para plato nuevo
        if (plato.controlarStock && plato.stockActual !== null && plato.stockActual !== undefined) {
          if (cantidad > plato.stockActual) {
            avisosStockAjustado.push(
              `solicitó ${cantidad} pero solo quedan ${plato.stockActual} porciones de "${plato.nombre}" (se aseguraron ${plato.stockActual})`,
            );
            cantidad = plato.stockActual;
          }
        }

        itemsEncontrados.push({
          platoId: plato.id,
          varianteId,
          nombre: nombreMostrar,
          cantidad,
          notas,
          precioUnitario,
          variantes: plato.variantes && plato.variantes.length > 0
            ? plato.variantes.map((v) => ({ id: v.id, nombre: v.nombre, precio: Number(v.precio) }))
            : undefined,
        });
      }
    }

    const total = itemsEncontrados.reduce(
      (sum, item) => sum + item.precioUnitario * item.cantidad,
      0,
    );

    let mensaje: string;
    let estado: EstadoConversacion = 'TOMANDO_PEDIDO';

    let complementoAvisos = '';
    if (avisosFueraHorario.length > 0) {
      complementoAvisos += `\nPor el horario actual, ${avisosFueraHorario.join(', ')} se sirve únicamente en esa franja horaria.`;
    }
    if (avisosAgotados.length > 0) {
      complementoAvisos += `\nLe informamos que ${avisosAgotados.join(', ')} se encuentra agotado en cocina en este momento.`;
    }
    if (avisosStockAjustado.length > 0) {
      complementoAvisos += `\nNota de disponibilidad: ${avisosStockAjustado.join('; ')}.`;
    }
    if (presentacionesPendientes.length > 0) complementoAvisos += `\n${presentacionesPendientes.join(' ')}`;

    if (soloConsultaPrecio) {
      mensaje = consultasPrecio.length
        ? `Con gusto. ${consultasPrecio.join('; ')}. ¿Desea agregar algo a su pedido?`
        : 'No encontré ese producto en la carta. Puede consultar la carta digital o indicarme su nombre.';
      estado = itemsEncontrados.length ? 'TOMANDO_PEDIDO' : 'SALUDO';
    } else if (itemsEncontrados.length > 0) {
      const resumen = itemsEncontrados.map((i) => {
        const descripcion = platosMap.get(i.platoId)?.descripcion;
        const medida = !i.varianteId && descripcion?.match(/\b\d+(?:[.,]\d+)?\s*(?:litros?|ml)\b/i)?.[0];
        return `${i.cantidad} × ${i.nombre}${medida ? ` (${medida})` : ''} (Bs. ${i.precioUnitario.toFixed(2)} c/u): Bs. ${(i.cantidad * i.precioUnitario).toFixed(2)}`;
      }).join('; ');
      mensaje = `Con mucho gusto. En su pedido: ${resumen}.${complementoAvisos} Total de esta ronda: Bs. ${total.toFixed(2)}. ¿Desea agregar algo más o enviar su pedido a cocina?`;
    } else if (presentacionesPendientes.length > 0) {
      mensaje = presentacionesPendientes.join(' ');
    } else if (avisosFueraHorario.length > 0) {
      estado = 'TOMANDO_PEDIDO';
      const sugeridos = platos
        .filter((p) => p.enHorario && (!p.controlarStock || p.stockActual == null || p.stockActual > 0))
        .slice(0, 3)
        .map((p) => p.nombre);
      const textoSugeridos = sugeridos.length > 0 ? ` En este horario contamos con ${sugeridos.join(', ')}.` : '';
      mensaje = `Con mucho gusto le atiendo. Por el horario actual (${this.obtenerHoraActualBolivia()}), ${avisosFueraHorario.join(', ')} no se encuentra en servicio en este momento.${textoSugeridos} ¿Le gustaría elegir alguna de estas opciones?`;
    } else if (avisosAgotados.length > 0) {
      estado = 'TOMANDO_PEDIDO';
      mensaje = `Le pedimos disculpas, el plato ${avisosAgotados.join(', ')} se encuentra agotado en cocina en este momento. Le recomendamos probar nuestras opciones disponibles en carta. ¿Cuál prefiere que le preparemos?`;
    } else {
      estado = 'SALUDO';
      mensaje = '¡Bienvenido a Peña Restaurant Tukuypaj! Soy Tukuy IA, su asistente virtual. Puedo recomendarle especialidades como nuestro Pique, Charque o Lapping, y registrar su pedido directamente. ¿Qué desea ordenar hoy?';
    }

    if (textoNorm.includes('eso es todo') || textoNorm.includes('confirmar') || textoNorm.includes('enviar')) {
      estado = 'CONFIRMACION_FINAL';
    }

    return {
      respuestaMesero: mensaje,
      comandaActualizada: itemsEncontrados,
      estadoConversacion: estado,
      totalEstimado: total,
      motor: 'local',
    };
  }

  // ─────────────────────────────────────────────
  // UTILIDADES DE NLP LOCAL
  // ─────────────────────────────────────────────

  /**
   * Normaliza texto: minúsculas, elimina tildes, caracteres especiales.
   */
  private normalizar(texto: string): string {
    return texto
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Busca coincidencia de un plato en el texto del cliente.
   * Usa aliases comunes + distancia de Levenshtein para tolerancia a errores.
   */
  private buscarCoincidenciaEnTexto(
    textoNorm: string,
    nombreNorm: string,
    palabrasPlato: string[],
  ): { indice: number } | null {
    // Coincidencia directa del nombre completo
    const idxDirecto = textoNorm.indexOf(nombreNorm);
    if (idxDirecto >= 0) return { indice: idxDirecto };

    // Aliases y variaciones comunes de la gastronomía boliviana
    const aliases: Record<string, string[]> = {
      'pique macho': ['pique', 'pikemacho', 'pique macho'],
      'silpancho cochabambino': ['silpancho', 'silpanchos'],
      'chicharron de cerdo': ['chicharron', 'chicharrones', 'chicharon'],
      'trancapecho': ['trancapecho', 'tranca', 'trancapechos'],
      'parrillada tukuypaj': ['parrillada', 'parrilla', 'parillada'],
      'lomo a la plancha': ['lomo', 'lomito', 'lomo plancha'],
      'chanka de pollo': ['chanka', 'chanca', 'chanka pollo'],
      'sopa de mani': ['sopa mani', 'sopa de mani', 'mani'],
      'anticuchos de corazon': ['anticucho', 'anticuchos', 'anti cucho'],
      'ranga ranga': ['ranga', 'rangaranga'],
      'chicha cochabambina': ['chicha', 'chichita'],
      'limonada con hierba buena': ['limonada', 'limonadas'],
      'refresco en botella': ['refresco', 'coca cola', 'cocacola', 'sprite', 'fanta', 'gaseosa'],
      'helado de canela': ['helado', 'helados'],
      'bunuelos con miel': ['bunuelo', 'bunuelos', 'buñuelo', 'buñuelos'],
    };

    // Buscar por aliases
    for (const [key, aliasList] of Object.entries(aliases)) {
      if (this.normalizar(key) === nombreNorm || this.levenshteinClose(nombreNorm, this.normalizar(key))) {
        for (const alias of aliasList) {
          const aliasNorm = this.normalizar(alias);
          const idx = textoNorm.indexOf(aliasNorm);
          if (idx >= 0) return { indice: idx };
        }
      }
    }

    // Coincidencia por palabras clave significativas evitando saludos/conectores y falsos positivos cortos
    const stopWords = new Set([
      'hola', 'buen', 'buenos', 'buenas', 'dias', 'tardes', 'noches',
      'quiero', 'quisiera', 'dame', 'mejor', 'dicho', 'favor', 'porfa',
      'gracias', 'solo', 'para', 'unos', 'unas', 'algo', 'como', 'esta',
      'todo', 'mesa', 'plato', 'platos', 'caldo', 'caldos',
    ]);
    const palabrasSignificativas = palabrasPlato.filter((p) => p.length >= 4 && !stopWords.has(p));
    const tokens = textoNorm.split(/\s+/).filter((t) => t.length >= 4 && !stopWords.has(t));

    for (const palabra of palabrasSignificativas) {
      for (const token of tokens) {
        if (token === palabra) {
          return { indice: textoNorm.indexOf(token) };
        }
        if (token.length >= 5 && palabra.length >= 5 && this.levenshteinClose(token, palabra)) {
          return { indice: textoNorm.indexOf(token) };
        }
      }
    }

    return null;
  }

  /**
   * Distancia de Levenshtein entre dos strings.
   */
  private levenshtein(a: string, b: string): number {
    const m = a.length;
    const n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () =>
      Array(n + 1).fill(0),
    );

    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;

    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] =
          a[i - 1] === b[j - 1]
            ? dp[i - 1][j - 1]
            : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
      }
    }
    return dp[m][n];
  }

  /**
   * Verifica si dos palabras son suficientemente similares
   * (tolerancia de ~25% de caracteres de error).
   */
  private levenshteinClose(a: string, b: string): boolean {
    const maxLen = Math.max(a.length, b.length);
    if (maxLen === 0) return true;
    const dist = this.levenshtein(a, b);
    return dist <= Math.ceil(maxLen * 0.25);
  }

  /**
   * Extrae la cantidad numérica más cercana a una posición en el texto.
   * Soporta números y palabras: "un", "dos", "tres", etc.
   */
  private extraerCantidad(texto: string, indice: number): number {
    const numerosTextuales: Record<string, number> = {
      un: 1, una: 1, uno: 1,
      dos: 2,
      tres: 3,
      cuatro: 4,
      cinco: 5,
      seis: 6,
      siete: 7,
      ocho: 8,
      nueve: 9,
      diez: 10,
      media: 1,
      medio: 1,
    };

    // Buscar en una ventana de 40 chars antes del match
    const ventana = texto.substring(Math.max(0, indice - 40), indice + 5)
      .replace(/\b\d+(?:\s+\d+)?\s*(?:litros?|ml)\b/g, ' ');

    // Buscar número escrito
    for (const [palabra, valor] of Object.entries(numerosTextuales)) {
      if (ventana.includes(palabra)) return valor;
    }

    // Buscar dígitos
    const digitMatch = ventana.match(/(\d+)/);
    if (digitMatch) {
      const num = parseInt(digitMatch[1], 10);
      if (num >= 1 && num <= 50) return num;
    }

    return 1; // Default
  }

  /**
   * Extrae notas de preparación comunes del texto.
   */
  private extraerNotas(texto: string): string {
    const patrones = [
      /sin\s+\w+/gi,
      /extra\s+\w+/gi,
      /bien\s+\w+/gi,
      /poco\s+\w+/gi,
      /con\s+mucho?\s+\w+/gi,
      /al\s+punto/gi,
      /termino\s+\w+/gi,
    ];

    const notas: string[] = [];
    for (const patron of patrones) {
      const matches = texto.match(patron);
      if (matches) {
        notas.push(...matches.map((m) => m.trim()));
      }
    }

    return notas.length > 0 ? notas.join(', ') : '';
  }

  private obtenerHoraActualBolivia(): string {
    try {
      const fecha = new Date().toLocaleTimeString('es-BO', {
        timeZone: 'America/La_Paz',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
      return fecha;
    } catch {
      const now = new Date();
      return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    }
  }

  /**
   * Obtiene la carta completa de la BD indicando para cada producto si está dentro de su horario de atención.
   */
  private async obtenerCartaDisponible(): Promise<PlatoDisponible[]> {
    let ahoraMinutos = 0;
    try {
      const boliviaStr = new Date().toLocaleString('en-US', { timeZone: 'America/La_Paz', hour12: false });
      const boliviaDate = new Date(boliviaStr);
      ahoraMinutos = boliviaDate.getHours() * 60 + boliviaDate.getMinutes();
    } catch {
      const now = new Date();
      ahoraMinutos = now.getHours() * 60 + now.getMinutes();
    }

    const platos = await this.prisma.plato.findMany({
      where: { disponible: true },
      select: {
        id: true,
        nombre: true,
        descripcion: true,
        precioVenta: true,
        categoriaId: true,
        categoria: { select: { nombre: true } },
        horaInicio: true,
        horaFin: true,
        stockActual: true,
        controlarStock: true,
        variantes: {
          where: { disponible: true },
          select: {
            id: true,
            nombre: true,
            precio: true,
          },
        },
      },
    });

    return platos.map((p) => {
      let enHorario = true;
      if (p.horaInicio) {
        const [hI, mI] = p.horaInicio.split(':').map(Number);
        const inicioMin = hI * 60 + mI;
        const [hF, mF] = (p.horaFin || '23:59').split(':').map(Number);
        const finMin = hF * 60 + mF;
        enHorario = ahoraMinutos >= inicioMin && ahoraMinutos <= finMin;
      }

      return {
        id: p.id,
        nombre: p.nombre,
        descripcion: p.descripcion,
        precioVenta: Number(p.precioVenta),
        categoriaId: p.categoriaId,
        categoriaNombre: p.categoria?.nombre,
        horaInicio: p.horaInicio,
        horaFin: p.horaFin,
        enHorario,
        stockActual: p.stockActual,
        controlarStock: p.controlarStock,
        variantes: p.variantes.map((v) => ({
          id: v.id,
          nombre: v.nombre,
          precio: Number(v.precio),
        })),
      };
    });
  }

  /**
   * Resuelve el mesaId numérico a partir del número visible (ej: "M03" → 3)
   */
  async resolverMesa(mesaNumero: string): Promise<{ id: number; numero: string; estado: string; meseroAsignadoId?: string | null }> {
    let mesa = await this.prisma.mesa.findUnique({
      where: { numero: mesaNumero },
      select: { id: true, numero: true, estado: true, activa: true, meseroAsignadoId: true },
    });

    if (!mesa) {
      const match = mesaNumero.match(/\d+/);
      if (match) {
        const num = String(parseInt(match[0], 10)).padStart(2, '0');
        mesa = await this.prisma.mesa.findFirst({
          where: {
            OR: [
              { numero: `M${num}` },
              { numero: match[0] },
              { numero: `Mesa ${match[0]}` },
              { numero: `Mesa ${num}` },
            ],
          },
          select: { id: true, numero: true, estado: true, activa: true, meseroAsignadoId: true },
        });
      }
    }

    if (!mesa || !mesa.activa) {
      throw new BadRequestException(`La mesa "${mesaNumero}" no existe o no está activa.`);
    }

    return mesa;
  }

  /**
   * Obtiene el ID del mesero humano responsable de la mesa.
   * Si la mesa no tiene asignado, recurre al mesero físico de turno para asegurar
   * responsabilidad operativa física en la auditoría y recibos.
   */
  async resolverMeseroResponsable(mesa: { meseroAsignadoId?: string | null }): Promise<string> {
    if (mesa.meseroAsignadoId) {
      return mesa.meseroAsignadoId;
    }

    const meseroHumano = await this.prisma.usuario.findFirst({
      where: { rol: 'MESERO', activo: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });

    if (meseroHumano) {
      return meseroHumano.id;
    }

    return this.obtenerUsuarioIA();
  }

  /**
   * Obtiene el ID del usuario virtual IA para usarlo como meseroId.
   */
  async obtenerUsuarioIA(): Promise<string> {
    const usuario = await this.prisma.usuario.findUnique({
      where: { email: 'ia@tukuypaj.com' },
      select: { id: true },
    });

    if (!usuario) {
      throw new BadRequestException(
        'El usuario del Sistema IA no está configurado. Ejecuta el seed.',
      );
    }

    return usuario.id;
  }
}
