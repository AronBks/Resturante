CREATE TABLE "qr_pagos" (
  "pedido_id" UUID NOT NULL,
  "alias" VARCHAR(30) NOT NULL,
  "datos" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "qr_pagos_pkey" PRIMARY KEY ("pedido_id"),
  CONSTRAINT "qr_pagos_pedido_id_fkey" FOREIGN KEY ("pedido_id") REFERENCES "pedidos"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "qr_pagos_alias_key" ON "qr_pagos"("alias");
