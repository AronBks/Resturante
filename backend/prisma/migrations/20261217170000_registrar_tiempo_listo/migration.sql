-- Sólo se registran tiempos nuevos; los históricos no se estiman.
ALTER TABLE "detalles_pedido" ADD COLUMN "listo_at" TIMESTAMP(3);
CREATE INDEX "detalles_pedido_listo_at_idx" ON "detalles_pedido"("listo_at");
