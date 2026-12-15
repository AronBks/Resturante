ALTER TABLE "pedidos" ADD COLUMN "factura_solicitada" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "factura_nombre" VARCHAR(120), ADD COLUMN "factura_documento" VARCHAR(30);
