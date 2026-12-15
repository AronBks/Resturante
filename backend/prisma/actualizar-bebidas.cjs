// Actualización puntual e idempotente de la carta; no elimina pedidos ni ventas.
require('dotenv').config({ quiet: true });
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

async function main() {
  const cambios = [
    ['Cascada', 'Bebida tradicional, botella de 3 litros.', 20],
    ['Del Valle', 'Jugo de frutas Del Valle, botella de 1 litro.'],
    ['Acuarius', 'Bebida isotónica Acuarius, botella de 1 litro.'],
    ['Pura Vida', 'Jugo de frutas Pura Vida, botella de 2 litros.'],
    ['Huari', 'Cerveza Huari, botella de 620 ml.'],
    ['Paceña', 'Cerveza Paceña, botella de 710 ml.'],
  ];
  await prisma.$transaction(async (tx) => {
    for (const nombre of ['Coca Cola', 'Fanta', 'Sprite']) {
      const productos = await tx.plato.findMany({ where: { nombre }, include: { variantes: true } });
      if (productos.length !== 1) throw new Error(`Se esperaba un producto llamado ${nombre}; encontrados: ${productos.length}`);
      const producto = productos[0];
      await tx.plato.update({ where: { id: producto.id }, data: { descripcion: `Gaseosa ${nombre} en botella de 2,5 o 3 litros.`, precioVenta: 20 } });
      for (const [presentacion, precio] of [['2,5 litros', 20], ['3 litros', 25]]) {
        const variantes = producto.variantes.filter((v) => v.nombre === presentacion);
        if (variantes.length > 1) throw new Error(`Presentación duplicada: ${nombre} ${presentacion}`);
        if (variantes.length) await tx.variantePlato.update({ where: { id: variantes[0].id }, data: { precio } });
        else await tx.variantePlato.create({ data: { platoId: producto.id, nombre: presentacion, precio } });
      }
    }
    for (const [nombre, descripcion, precio] of cambios) {
      const existentes = await tx.plato.findMany({ where: { nombre }, select: { id: true } });
      if (existentes.length !== 1) throw new Error(`Se esperaba un producto llamado ${nombre}; encontrados: ${existentes.length}`);
      await tx.plato.update({ where: { id: existentes[0].id }, data: { descripcion, ...(precio === undefined ? {} : { precioVenta: precio }) } });
    }
    const categoria = await tx.categoriaPlato.findUnique({ where: { nombre: 'Cerveza' } });
    if (!categoria) throw new Error('No existe la categoría Cerveza');
    const inca = await tx.plato.findMany({ where: { nombre: { in: ['Bicervecina El Inca', 'Bi-cervecina El Inca'] } }, select: { id: true } });
    if (inca.length > 1) throw new Error('Hay más de una Bi-cervecina El Inca');
    const datos = { nombre: 'Bi-cervecina El Inca', descripcion: 'Bi-cervecina El Inca, botella de 1 litro.', precioVenta: 20, imagenUrl: '/public/platos/bicervecinaelinca.webp', categoriaId: categoria.id };
    if (inca.length) await tx.plato.update({ where: { id: inca[0].id }, data: datos });
    else await tx.plato.create({ data: { ...datos, controlarStock: false, stockActual: null } });
  });
  console.log('Bebidas actualizadas; se conservaron los pedidos y el stock existente.');
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => prisma.$disconnect());
