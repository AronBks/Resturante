import {
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  IsNumber,
  IsEnum,
  Min,
  Max,
} from 'class-validator';

export enum MetodoPagoDto {
  EFECTIVO = 'EFECTIVO',
  TARJETA = 'TARJETA',
  QR = 'QR',
}

export class RegistrarPagoDto {
  @IsUUID()
  @IsNotEmpty()
  pedidoId: string;

  @IsEnum(MetodoPagoDto)
  @IsNotEmpty()
  metodoPago: MetodoPagoDto;

  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(99999999.99)
  montoRecibido: number;

  @IsString()
  @IsOptional()
  aliasQr?: string;

  @IsString()
  @IsOptional()
  nit?: string;

  @IsString()
  @IsOptional()
  razonSocial?: string;

}
