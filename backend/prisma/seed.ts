import { PrismaClient, RolUsuario } from '@prisma/client';
import * as bcrypt from 'bcrypt';

const prisma = new PrismaClient();

async function main() {
  const demo = process.env.DEMO_MODE === 'true';
  const demoPassword = process.env.DEMO_SEED_PASSWORD || '';
  if (demo) {
    if (demoPassword.length < 12) throw new Error('DEMO_SEED_PASSWORD debe tener al menos 12 caracteres.');
    const [usuarios, ...otros] = await Promise.all([
      prisma.usuario.count(), prisma.pedido.count(), prisma.mesa.count(), prisma.plato.count(),
      prisma.transaccion.count(), prisma.caja.count(), prisma.detallePedido.count(),
      prisma.variantePlato.count(), prisma.categoriaPlato.count(), prisma.qrPago.count(), prisma.factura.count(),
    ]);
    if (usuarios > 0) {
      console.log('La base de demostración ya está inicializada; se conservan los datos existentes.');
      return;
    }
    if (otros.some((cantidad) => cantidad > 0)) throw new Error('La base no está vacía; no se ejecutará el seed destructivo.');
  }
  console.log('🌱 Iniciando seed oficial — Peña Restaurant Tukuypaj...\n');

  // ── Limpieza previa ──
  console.log('🗑️  Limpiando datos anteriores...');
  await prisma.transaccion.deleteMany({});
  await prisma.caja.deleteMany({});
  await prisma.detallePedido.deleteMany({});
  await prisma.pedido.deleteMany({});
  await prisma.variantePlato.deleteMany({});
  await prisma.plato.deleteMany({});
  await prisma.categoriaPlato.deleteMany({});
  await prisma.mesa.deleteMany({});
  await prisma.usuario.deleteMany({});
  console.log('✅ Base de datos limpia.\n');

  // ── 1. USUARIOS ──
  const salt = await bcrypt.genSalt(10);

  await prisma.usuario.createMany({
    data: [
      {
        nombre: 'Dumar Foronda Heredia',
        email: 'dumar.foronda@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'admin123', salt),
        rol: RolUsuario.ADMIN,
      },
      {
        nombre: 'Carlos Condori Vargas',
        email: 'carlos.condori@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'mesero123', salt),
        rol: RolUsuario.MESERO,
      },
      {
        nombre: 'Luis Fernando Quispe',
        email: 'luis.quispe@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'mesero123', salt),
        rol: RolUsuario.MESERO,
      },
      {
        nombre: 'Valeria Arce Vargas',
        email: 'valeria.arce@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'mesero123', salt),
        rol: RolUsuario.MESERO,
      },
      {
        nombre: 'Miguel Ángel Torres',
        email: 'miguel.torres@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'chef123', salt),
        rol: RolUsuario.CHEF,
      },
      {
        nombre: 'Ana Belén Rojas',
        email: 'ana.rojas@tukuypaj.com',
        passwordHash: await bcrypt.hash(demo ? demoPassword : 'cajero123', salt),
        rol: RolUsuario.CAJERO,
      },
      {
        nombre: 'Asistente IA Tukuypaj',
        email: 'ia@tukuypaj.com',
        passwordHash: await bcrypt.hash('ia-system-no-login', salt),
        rol: RolUsuario.MESERO,
        activo: true,
      },
    ],
  });
  console.log('✅ Usuarios creados (6)');

  // ── 2. MESAS (15 Mesas en Salón — 5 por cada mesero) ──
  const carlos = await prisma.usuario.findUnique({ where: { email: 'carlos.condori@tukuypaj.com' } });
  const luis = await prisma.usuario.findUnique({ where: { email: 'luis.quispe@tukuypaj.com' } });
  const valeria = await prisma.usuario.findUnique({ where: { email: 'valeria.arce@tukuypaj.com' } });

  const mesasData = [
    { numero: 'M01', capacidad: 6, mesero: carlos,  posicion: { x: 80,  y: 180, zona: 'Zona Central' } },
    { numero: 'M02', capacidad: 4, mesero: carlos,  posicion: { x: 230, y: 180, zona: 'Zona Central' } },
    { numero: 'M03', capacidad: 4, mesero: carlos,  posicion: { x: 380, y: 180, zona: 'Zona Central' } },
    { numero: 'M04', capacidad: 6, mesero: carlos,  posicion: { x: 530, y: 180, zona: 'Zona Central' } },
    { numero: 'M05', capacidad: 4, mesero: carlos,  posicion: { x: 80,  y: 320, zona: 'Zona Ventanales' } },
    { numero: 'M06', capacidad: 4, mesero: luis,    posicion: { x: 230, y: 320, zona: 'Zona Ventanales' } },
    { numero: 'M07', capacidad: 4, mesero: luis,    posicion: { x: 380, y: 320, zona: 'Zona Ventanales' } },
    { numero: 'M08', capacidad: 4, mesero: luis,    posicion: { x: 530, y: 320, zona: 'Zona Ventanales' } },
    { numero: 'M09', capacidad: 4, mesero: luis,    posicion: { x: 700, y: 180, zona: 'Barra' } },
    { numero: 'M10', capacidad: 4, mesero: luis,    posicion: { x: 700, y: 320, zona: 'Barra' } },
    { numero: 'M11', capacidad: 4, mesero: valeria, posicion: { x: 80,  y: 460, zona: 'Zona Central' } },
    { numero: 'M12', capacidad: 6, mesero: valeria, posicion: { x: 230, y: 460, zona: 'Zona Central' } },
    { numero: 'M13', capacidad: 4, mesero: valeria, posicion: { x: 380, y: 460, zona: 'Zona Ventanales' } },
    { numero: 'M14', capacidad: 4, mesero: valeria, posicion: { x: 530, y: 460, zona: 'Zona Ventanales' } },
    { numero: 'M15', capacidad: 6, mesero: valeria, posicion: { x: 700, y: 460, zona: 'Salón Principal' } },
  ];

  for (const mesa of mesasData) {
    const mesaCreada = await prisma.mesa.create({
      data: {
        numero: mesa.numero,
        capacidad: mesa.capacidad,
        meseroAsignadoId: mesa.mesero?.id || null,
        posicion: JSON.stringify(mesa.posicion),
      },
    });

    if (mesa.mesero) {
      const nombreMesero = mesa.mesero.nombre;
      await (prisma as any).auditoriaEvento.create({
        data: {
          tipoEvento: 'ASIGNACION_MESERO',
          mesaId: mesaCreada.id,
          mesaNumero: mesaCreada.numero,
          usuarioNombre: 'Dumar Foronda Heredia',
          rolUsuario: 'ADMIN',
          meseroResponsableNombre: nombreMesero,
          descripcion: `Apertura de turno: Mesa ${mesaCreada.numero} asignada al mesero ${nombreMesero}`,
          metadata: { meseroId: mesa.mesero.id, meseroNombre: nombreMesero },
        },
      });
    }
  }
  console.log('✅ Mesas creadas (15) con meseros asignados y auditoría inicial');

  // ── 3. CATEGORÍAS ──
  const catPlatos = await prisma.categoriaPlato.create({
    data: { nombre: 'Platos', descripcion: 'Platos principales — disponibles desde las 12:00', orden: 1 },
  });
  const catCaldos = await prisma.categoriaPlato.create({
    data: { nombre: 'Caldos', descripcion: 'Caldos de mañana — disponibles de 9:00 a 13:00', orden: 2 },
  });
  const catGaseosas = await prisma.categoriaPlato.create({
    data: { nombre: 'Gaseosas', descripcion: 'Refrescos y bebidas frías', orden: 3 },
  });
  const catJugos = await prisma.categoriaPlato.create({
    data: { nombre: 'Jugos', descripcion: 'Jugos y bebidas naturales', orden: 4 },
  });
  const catHervidos = await prisma.categoriaPlato.create({
    data: { nombre: 'Hervidos', descripcion: 'Hervidos artesanales en jarra', orden: 5 },
  });
  const catCerveza = await prisma.categoriaPlato.create({
    data: { nombre: 'Cerveza', descripcion: 'Cervezas nacionales', orden: 6 },
  });
  console.log('✅ Categorías creadas (6)');

  // ── 4. PLATOS PRINCIPALES (disponibles 12:00 - cierre) ──
  const IMG = {
    pique:     '/public/platos/pique.webp',
    charque:   '/public/platos/charque.webp',
    planchita: '/public/platos/planchita.webp',
    matambre:  '/public/platos/matambre.webp',
    lapping:   '/public/platos/lapping.webp',
    pampa:     '/public/platos/pampa.webp',
    picante:   '/public/platos/picante.webp',
    caldo:     '/public/platos/caldocola.webp',
    gaseosa:   '/public/platos/cocacola.webp',
    jugo:      '/public/platos/delvalle.webp',
    hervido:   '/public/platos/hervido.webp',
    cerveza:   '/public/platos/huari.webp',
  };

  const platosData = [
    // ── PLATOS (12:00 - 17:00) ──
    {
      nombre: 'Pique',
      descripcion: 'Trozos de lomo de res y salchicha salteados con papas fritas, locoto, tomate, cebolla y huevo. El orgullo de Tukuypaj.',
      precioVenta: 80,
      imagenUrl: IMG.pique,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
      variantes: [
        { nombre: 'Entero', precio: 120 },
        { nombre: 'Medio', precio: 80 },
        { nombre: 'Pique Tukuypaj (Especial)', precio: 180 },
      ],
    },
    {
      nombre: 'Charque',
      descripcion: 'Carne de res charqueada y frita, servida con mote, chuño y ensalada fresca.',
      precioVenta: 80,
      imagenUrl: IMG.charque,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
      variantes: [
        { nombre: 'Entero', precio: 120 },
        { nombre: 'Medio', precio: 80 },
      ],
    },
    {
      nombre: 'Planchita',
      descripcion: 'Filete de res a la plancha con papas doradas, arroz blanco y ensalada mixta.',
      precioVenta: 120,
      imagenUrl: IMG.planchita,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
      variantes: [
        { nombre: 'Entero', precio: 120 },
      ],
    },
    {
      nombre: 'Matambre',
      descripcion: 'Carne de res enrollada con relleno criollo, cocida a la parrilla. Clásico de la peña.',
      precioVenta: 80,
      imagenUrl: IMG.matambre,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
      variantes: [
        { nombre: 'Entero', precio: 120 },
        { nombre: 'Medio', precio: 80 },
      ],
    },
    {
      nombre: 'Lapping',
      descripcion: 'Plato individual de carne de cordero al horno con acompañamiento tradicional.',
      precioVenta: 80,
      imagenUrl: IMG.lapping,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
    },
    {
      nombre: "Pamp'aku",
      descripcion: "Carne de res asada al estilo pamp'aku, envuelta en panca y cocida a las brasas. Sabor único.",
      precioVenta: 80,
      imagenUrl: IMG.pampa,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
      variantes: [
        { nombre: 'Entero', precio: 120 },
        { nombre: 'Medio', precio: 80 },
      ],
    },
    {
      nombre: 'Picante Mixto',
      descripcion: 'Combinación de pollo y lengua en salsa picante cochabambina. Plato individual.',
      precioVenta: 80,
      imagenUrl: IMG.picante,
      categoriaId: catPlatos.id,
      horaInicio: '12:00',
      horaFin: '17:00',
    },

    // ── CALDOS (09:00 - 13:00) ──
    {
      nombre: 'Kawi',
      descripcion: 'Caldo de pata de res, reconfortante y sustancioso. Disponible solo en la mañana.',
      precioVenta: 22,
      imagenUrl: '/public/platos/kawi.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Caldo de Cola',
      descripcion: 'Caldo de cola de res con papa, nabo y hierbas aromáticas. Ideal para la mañana.',
      precioVenta: 22,
      imagenUrl: IMG.caldo,
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Riñón',
      descripcion: 'Caldo de riñón de res sazonado con especias y papas. Listo desde las 9:00.',
      precioVenta: 22,
      imagenUrl: '/public/platos/rinon.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Riñón al Perol',
      descripcion: 'Riñón de res preparado al perol con locoto y cebolla. Versión especial más completa.',
      precioVenta: 28,
      imagenUrl: '/public/platos/rinonperol.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Chanka de Pollo',
      descripcion: 'Sopa espesa de pollo con papa, chuño y ají amarillo cochabambino.',
      precioVenta: 22,
      imagenUrl: '/public/platos/chankapollo.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Pulpito',
      descripcion: 'Caldo de menudencia de res con verduras y hierbas. Reconfortante y nutritivo.',
      precioVenta: 22,
      imagenUrl: '/public/platos/pulpitos.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },
    {
      nombre: 'Mixto',
      descripcion: 'La combinación perfecta: Pollo, Cola y Kawi en un solo caldo. El favorito de la mañana.',
      precioVenta: 28,
      imagenUrl: '/public/platos/mixto.webp',
      categoriaId: catCaldos.id,
      horaInicio: '09:00',
      horaFin: '13:00',
    },

    // ── GASEOSAS ──
    {
      nombre: 'Coca Cola',
      descripcion: 'Gaseosa Coca-Cola en botella de 2,5 o 3 litros.',
      precioVenta: 20,
      variantes: [{ nombre: '2,5 litros', precio: 20 }, { nombre: '3 litros', precio: 25 }],
      imagenUrl: IMG.gaseosa,
      categoriaId: catGaseosas.id,
    },
    {
      nombre: 'Fanta',
      descripcion: 'Gaseosa Fanta en botella de 2,5 o 3 litros.',
      precioVenta: 20,
      variantes: [{ nombre: '2,5 litros', precio: 20 }, { nombre: '3 litros', precio: 25 }],
      imagenUrl: '/public/platos/fanta.webp',
      categoriaId: catGaseosas.id,
    },
    {
      nombre: 'Sprite',
      descripcion: 'Gaseosa Sprite en botella de 2,5 o 3 litros.',
      precioVenta: 20,
      variantes: [{ nombre: '2,5 litros', precio: 20 }, { nombre: '3 litros', precio: 25 }],
      imagenUrl: '/public/platos/sprite.webp',
      categoriaId: catGaseosas.id,
    },
    {
      nombre: 'Simba',
      descripcion: 'Gaseosa nacional botella familiar 2 Litros.',
      precioVenta: 18,
      imagenUrl: '/public/platos/simba.webp',
      categoriaId: catGaseosas.id,
    },
    {
      nombre: 'Cascada',
      descripcion: 'Bebida tradicional, botella de 3 litros.',
      precioVenta: 20,
      imagenUrl: '/public/platos/cascada.webp',
      categoriaId: catGaseosas.id,
    },

    // ── JUGOS ──
    {
      nombre: 'Del Valle',
      descripcion: 'Jugo de frutas Del Valle, botella de 1 litro.',
      precioVenta: 18,
      imagenUrl: IMG.jugo,
      categoriaId: catJugos.id,
    },
    {
      nombre: 'Acuarius',
      descripcion: 'Bebida isotónica Acuarius, botella de 1 litro.',
      precioVenta: 18,
      imagenUrl: '/public/platos/acuarius.webp',
      categoriaId: catJugos.id,
    },
    {
      nombre: 'Pura Vida',
      descripcion: 'Jugo de frutas Pura Vida, botella de 2 litros.',
      precioVenta: 18,
      imagenUrl: '/public/platos/puravida.webp',
      categoriaId: catJugos.id,
    },

    // ── HERVIDOS ──
    {
      nombre: 'Hervido',
      descripcion: 'Bebida caliente artesanal de hierbas y frutas. Preparado en jarra.',
      precioVenta: 10,
      imagenUrl: IMG.hervido,
      categoriaId: catHervidos.id,
      variantes: [
        { nombre: 'Jarra Media (Pequeño)', precio: 10 },
        { nombre: 'Jarra Entera (Grande)', precio: 20 },
      ],
    },

    // ── CERVEZA ──
    {
      nombre: 'Huari',
      descripcion: 'Cerveza Huari, botella de 620 ml.',
      precioVenta: 25,
      imagenUrl: IMG.cerveza,
      categoriaId: catCerveza.id,
    },
    {
      nombre: 'Paceña',
      descripcion: 'Cerveza Paceña, botella de 710 ml.',
      precioVenta: 20,
      imagenUrl: '/public/platos/pacena.webp',
      categoriaId: catCerveza.id,
    },
    {
      nombre: 'Bi-cervecina El Inca',
      descripcion: 'Bi-cervecina El Inca, botella de 1 litro.',
      precioVenta: 20,
      imagenUrl: '/public/platos/bicervecinaelinca.webp',
      categoriaId: catCerveza.id,
    },
  ];

  for (const plato of platosData) {
    const { variantes, horaInicio, horaFin, ...platoBase } = plato as any;
    await prisma.plato.create({
      data: {
        ...platoBase,
        stockActual: platoBase.stockActual ?? 15,
        controlarStock: true,
        disponible: true,
        horaInicio: horaInicio ?? null,
        horaFin: horaFin ?? null,
        variantes: variantes
          ? { create: variantes.map((v: any) => ({ nombre: v.nombre, precio: v.precio })) }
          : undefined,
      },
    });
  }
  console.log(`✅ Platos y bebidas creados (${platosData.length})`);

  // ── Resumen ──
  console.log('\n════════════════════════════════════════════');
  console.log('  🎭 Peña Tukuypaj — Carta Oficial Cargada');
  console.log('  📋 7 Platos | 7 Caldos | 11 Bebidas');
  console.log('════════════════════════════════════════════\n');
  if (!demo) {
    console.log('  🔑 Credenciales:');
    console.log('     dumar.foronda@tukuypaj.com / admin123');
    console.log('     ana.rojas@tukuypaj.com / cajero123');
    console.log('     miguel.torres@tukuypaj.com / chef123');
  }
}

main()
  .catch((e) => {
    console.error('❌ Error en el seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
