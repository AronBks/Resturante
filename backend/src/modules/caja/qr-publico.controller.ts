import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Headers,
  HttpCode,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  Allow,
  IsBoolean,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AuthGuard } from '@nestjs/passport';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { SipQrService } from './sip-qr.service';

class GenerarQrRequestDto {
  @Type(() => Number)
  @IsNumber()
  @IsPositive()
  monto!: number;

  @IsOptional()
  @Allow()
  mesaNumero?: number | string;

  @IsOptional()
  @IsString()
  glosa?: string;

  @IsOptional()
  @IsString()
  alias?: string;

  @IsOptional()
  @IsBoolean()
  forzarNuevo?: boolean;
}

class ConfirmaPagoCallbackDto {
  @IsString()
  alias!: string;

  @IsOptional()
  @Allow()
  numeroOrdenOriginante?: string;

  @IsOptional()
  @Allow()
  monto?: number;

  @IsOptional()
  @Allow()
  idQr?: string;

  @IsOptional()
  @Allow()
  moneda?: string;

  @IsOptional()
  @Allow()
  fechaproceso?: string;

  @IsOptional()
  @Allow()
  cuentaCliente?: string;

  @IsOptional()
  @Allow()
  nombreCliente?: string;

  @IsOptional()
  @Allow()
  documentoCliente?: string;
}

@Controller('caja/qr')
export class QrPublicoController {
  constructor(private readonly sipQrService: SipQrService) {}

  /**
   * Genera un QR Simple oficial en Banco BISA / SIP.
   * POST /api/caja/qr/generar
   */
  @Post('generar')
  @HttpCode(200)
  async generarQr(@Body() body: GenerarQrRequestDto) {
    return this.sipQrService.generarQr({
      monto: body.monto,
      mesaNumero: body.mesaNumero,
      glosa: body.glosa,
      alias: body.alias,
      forzarNuevo: body.forzarNuevo,
    });
  }

  /**
   * Consulta el estado de un QR en tiempo real contra SIP.
   * GET /api/caja/qr/estado/:alias
   */
  @Get('estado/:alias')
  async consultarEstado(@Param('alias') alias: string) {
    const { cuentaCliente, documentoCliente, ...estado } =
      await this.sipQrService.consultarEstado(alias);
    return estado;
  }

  /**
   * Inhabilita un QR previamente generado en SIP.
   * POST /api/caja/qr/inhabilitar/:alias
   */
  @Post('inhabilitar/:alias')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles('ADMIN', 'CAJERO')
  @HttpCode(200)
  async inhabilitarQr(@Param('alias') alias: string) {
    return this.sipQrService.inhabilitarQr(alias);
  }

  /**
   * Webhook de confirmación de pago enviado por SIP (METODO DE LA EMPRESA).
   * POST /api/caja/qr/confirma-pago
   */
  @Post('confirma-pago')
  @HttpCode(200)
  confirmaPago(
    @Body() body: ConfirmaPagoCallbackDto,
    @Headers('authorization') authHeader?: string,
  ) {
    if (!this.sipQrService.validarBasicAuthCallback(authHeader)) {
      throw new UnauthorizedException('Credenciales Basic Auth inválidas.');
    }
    return this.sipQrService.registrarCallbackPago(body);
  }
}
