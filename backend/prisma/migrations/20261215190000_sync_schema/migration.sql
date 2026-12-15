-- Sincroniza el esquema sin eliminar tablas ni columnas históricas.
-- CreateEnum
CREATE TYPE "OrigenPedido" AS ENUM ('MESERO_POS', 'IA_DON_BETO', 'CLIENTE_DIGITAL');

-- CreateEnum
CREATE TYPE "EstadoFactura" AS ENUM ('EMITIDA', 'ANULADA');

-- AlterTable
ALTER TABLE "detalles_pedido" ADD COLUMN     "variante_id" UUID,
ADD COLUMN     "variante_nombre_snapshot" VARCHAR(100);

-- AlterTable
ALTER TABLE "mesas" ADD COLUMN     "mesero_asignado_id" UUID,
ALTER COLUMN "posicion" SET DEFAULT '{"x": 0, "y": 0, "zona": "Zona Central"}';

-- AlterTable
ALTER TABLE "pedidos" ADD COLUMN     "canal_origen" "OrigenPedido" NOT NULL DEFAULT 'MESERO_POS',
ADD COLUMN     "cuenta_entregada_at" TIMESTAMP(3),
ADD COLUMN     "cuenta_solicitada_at" TIMESTAMP(3),
ADD COLUMN     "metodo_pago_preferido" VARCHAR(20),
ADD COLUMN     "monto_paga_con" DECIMAL(10,2);

-- AlterTable
ALTER TABLE "platos" ADD COLUMN     "controlar_stock" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "hora_fin" VARCHAR(5),
ADD COLUMN     "hora_inicio" VARCHAR(5),
ADD COLUMN     "stock_actual" INTEGER,
ADD COLUMN     "stock_minimo" INTEGER NOT NULL DEFAULT 3;

-- AlterTable
ALTER TABLE "transacciones" ADD COLUMN     "nit" VARCHAR(50),
ADD COLUMN     "razon_social" VARCHAR(150);

-- AlterTable
ALTER TABLE "usuarios" ADD COLUMN     "permisos" JSONB DEFAULT '{"puedeTomarPedidos": true, "puedeCobrarCaja": false, "puedeOperarCocina": false, "puedeReabrirComandas": false, "puedeModificarCarta": false, "puedeVerFinanzas": false, "puedeAdministrarUsuarios": false}';

-- CreateTable
CREATE TABLE "facturas" (
    "id" UUID NOT NULL,
    "nro_factura" VARCHAR(50) NOT NULL,
    "codigo_control" VARCHAR(100) NOT NULL,
    "nit_cliente" VARCHAR(50) NOT NULL,
    "razon_social" VARCHAR(150) NOT NULL,
    "telefono_cliente" VARCHAR(50),
    "subtotal" DECIMAL(10,2) NOT NULL,
    "propina" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(10,2) NOT NULL,
    "metodo_pago" "MetodoPago" NOT NULL,
    "estado" "EstadoFactura" NOT NULL DEFAULT 'EMITIDA',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "transaccion_id" UUID,
    "pedido_id" UUID,

    CONSTRAINT "facturas_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variantes_plato" (
    "id" UUID NOT NULL,
    "plato_id" UUID NOT NULL,
    "nombre" VARCHAR(50) NOT NULL,
    "precio" DECIMAL(10,2) NOT NULL,
    "disponible" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "variantes_plato_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auditoria_eventos" (
    "id" UUID NOT NULL,
    "tipo_evento" VARCHAR(50) NOT NULL,
    "mesa_id" INTEGER,
    "mesa_numero" VARCHAR(20),
    "usuario_id" UUID,
    "usuario_nombre" VARCHAR(100),
    "rol_usuario" VARCHAR(50),
    "mesero_responsable_nombre" VARCHAR(100),
    "canal_origen" "OrigenPedido",
    "descripcion" VARCHAR(500) NOT NULL,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auditoria_eventos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "facturas_nro_factura_key" ON "facturas"("nro_factura");

-- CreateIndex
CREATE UNIQUE INDEX "facturas_transaccion_id_key" ON "facturas"("transaccion_id");

-- CreateIndex
CREATE INDEX "facturas_nit_cliente_idx" ON "facturas"("nit_cliente");

-- CreateIndex
CREATE INDEX "facturas_created_at_idx" ON "facturas"("created_at");

-- CreateIndex
CREATE INDEX "variantes_plato_plato_id_idx" ON "variantes_plato"("plato_id");

-- CreateIndex
CREATE INDEX "auditoria_eventos_mesa_id_idx" ON "auditoria_eventos"("mesa_id");

-- CreateIndex
CREATE INDEX "auditoria_eventos_usuario_id_idx" ON "auditoria_eventos"("usuario_id");

-- CreateIndex
CREATE INDEX "auditoria_eventos_tipo_evento_idx" ON "auditoria_eventos"("tipo_evento");

-- CreateIndex
CREATE INDEX "auditoria_eventos_created_at_idx" ON "auditoria_eventos"("created_at");

-- CreateIndex
CREATE INDEX "detalles_pedido_variante_id_idx" ON "detalles_pedido"("variante_id");

-- CreateIndex
CREATE INDEX "mesas_mesero_asignado_id_idx" ON "mesas"("mesero_asignado_id");

-- CreateIndex
CREATE INDEX "pedidos_canal_origen_idx" ON "pedidos"("canal_origen");

-- AddForeignKey
ALTER TABLE "mesas" ADD CONSTRAINT "mesas_mesero_asignado_id_fkey" FOREIGN KEY ("mesero_asignado_id") REFERENCES "usuarios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "detalles_pedido" ADD CONSTRAINT "detalles_pedido_variante_id_fkey" FOREIGN KEY ("variante_id") REFERENCES "variantes_plato"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_transaccion_id_fkey" FOREIGN KEY ("transaccion_id") REFERENCES "transacciones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variantes_plato" ADD CONSTRAINT "variantes_plato_plato_id_fkey" FOREIGN KEY ("plato_id") REFERENCES "platos"("id") ON DELETE CASCADE ON UPDATE CASCADE;

