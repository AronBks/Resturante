import { Module } from '@nestjs/common';
import { CajaService } from './caja.service';
import { FacturacionService } from './facturacion.service';
import { SipQrService } from './sip-qr.service';
import { CajaController } from './caja.controller';
import { FacturaPublicaController } from './factura-publica.controller';
import { QrPublicoController } from './qr-publico.controller';
import { PrismaModule } from '../../prisma/prisma.module';
import { PedidosModule } from '../pedidos/pedidos.module';
import { CartaModule } from '../carta/carta.module';

@Module({
  imports: [PrismaModule, PedidosModule, CartaModule],
  controllers: [CajaController, FacturaPublicaController, QrPublicoController],
  providers: [CajaService, FacturacionService, SipQrService],
  exports: [CajaService, FacturacionService, SipQrService],
})
export class CajaModule {}

