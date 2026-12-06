import { ApiExtraModels, ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { ResourceRequestCategory } from './submission-category';
import { submissionLineClosureValues } from './submission-line-closure';
import {
  CursorPageInfoDto,
  SubmittedConditionsDto,
  SubmissionLineProblemDto,
  SubmissionRequestOutcomeDto,
} from '../common/resource-allocation-contract.dto';

export class CreateSubmissionLineRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  attemptKey!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  groupId!: string;

  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  resourceProfileId!: string;

  @ApiProperty({ type: String, format: 'date', example: '2027-01-11' })
  @IsString()
  @Length(10, 10)
  startDate!: string;

  @ApiProperty({ type: String, format: 'date', example: '2027-01-29' })
  @IsString()
  @Length(10, 10)
  endDate!: string;

  @ApiProperty({ type: Number, example: 20 })
  @IsNumber({ allowNaN: false, allowInfinity: false })
  weeklyHours!: number;

  @ApiPropertyOptional({ type: String, maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;

  @ApiPropertyOptional({
    type: String,
    format: 'uuid',
    description: 'Failed batch line this attempt corrects ("Edit and retry"). When the batch is received, that line is closed as retried (ADR-028): 404 if it is not one of your lines, 422 if it did not fail definitively, 409 if another attempt already retried it.',
  })
  @IsOptional()
  @IsUUID()
  retryOfLineId?: string;
}

export class CreateResourceSubmissionRequestDto {
  @ApiProperty({ type: String, format: 'uuid' })
  @IsUUID()
  initiativeId!: string;

  @ApiProperty({ enum: ResourceRequestCategory })
  @IsEnum(ResourceRequestCategory)
  category!: ResourceRequestCategory;

  @ApiProperty({ type: () => CreateSubmissionLineRequestDto, isArray: true, minItems: 1, maxItems: 100 })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CreateSubmissionLineRequestDto)
  lines!: CreateSubmissionLineRequestDto[];
}

export class SubmissionCountsDto {
  @ApiProperty({ type: Number }) received!: number;
  @ApiProperty({ type: Number }) processing!: number;
  @ApiProperty({ type: Number }) succeeded!: number;
  @ApiProperty({ type: Number }) failed!: number;
}

export class ResourceSubmissionResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'date-time' }) receivedAt!: string;
  @ApiProperty({ type: Number }) lineCount!: number;
  @ApiProperty({ type: () => SubmissionCountsDto }) counts!: SubmissionCountsDto;
  @ApiProperty({ type: Number, description: 'Distinct lines of this batch that failed definitively and have no closure (ADR-028).' })
  openFailures!: number;
}

export class SubmissionLineRetriedInDto {
  @ApiProperty({ type: String, format: 'uuid', description: 'Batch that received the newer attempt.' }) submissionId!: string;
  @ApiProperty({ type: String, format: 'date-time', description: 'When that batch was received.' }) receivedAt!: string;
}

@ApiExtraModels(SubmissionRequestOutcomeDto)
export class ResourceSubmissionLineResponseDto {
  @ApiProperty({ type: String, format: 'uuid' }) id!: string;
  @ApiProperty({ type: String, format: 'uuid' }) attemptKey!: string;
  @ApiProperty({ type: () => SubmittedConditionsDto }) submittedConditions!: SubmittedConditionsDto;
  @ApiProperty({ enum: ['RECEIVED', 'PROCESSING', 'SUCCEEDED', 'FAILED'] }) status!: string;
  @ApiPropertyOptional({ type: String, format: 'uuid' }) requestId?: string;
  @ApiPropertyOptional({ type: () => SubmissionLineProblemDto }) problem?: SubmissionLineProblemDto;
  @ApiProperty({ type: String, format: 'date-time' }) receivedAt!: string;
  @ApiPropertyOptional({ type: String, format: 'date-time' }) completedAt?: string;
  @ApiPropertyOptional({ type: Object, oneOf: [{ type: 'string' }, { $ref: '#/components/schemas/SubmissionRequestOutcomeDto' }] })
  requestOutcome?: string | SubmissionRequestOutcomeDto;
  @ApiProperty({ type: Number, description: 'Strong version for If-Match on line commands; the ETag is its quoted value.', example: 2 })
  version!: number;
  @ApiPropertyOptional({ enum: submissionLineClosureValues, description: 'Present when a definitive failure was closed (ADR-028). A FAILED line without closure is an open failure.' })
  closure?: typeof submissionLineClosureValues[number];
  @ApiPropertyOptional({ type: String, format: 'date-time' }) closedAt?: string;
  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'The newer attempt that closed this line as retried.' })
  retriedByLineId?: string;
  @ApiPropertyOptional({ type: () => SubmissionLineRetriedInDto, description: 'For a line closed as retried: the batch of the newer attempt. Present in batch line collections.' })
  retriedIn?: SubmissionLineRetriedInDto;
  @ApiPropertyOptional({ type: String, format: 'uuid', description: 'The failed line this attempt was retried from.' })
  retryOfLineId?: string;
}

export class OpenSubmissionFailuresResponseDto {
  @ApiProperty({
    type: Number,
    minimum: 0,
    description: 'Distinct batch lines of the current requester that failed definitively and have no closure (ADR-028). Received, processing, succeeded, dismissed and retried lines do not count.',
  })
  openFailures!: number;
}

export class UpdateSubmissionLineRequestDto {
  @ApiProperty({ enum: ['dismissed'], description: 'Dismiss an open definitive failure. Dismissal cannot be undone.' })
  @IsIn(['dismissed'])
  closure!: 'dismissed';
}

export class ResourceSubmissionCollectionResponseDto {
  @ApiProperty({ type: () => ResourceSubmissionResponseDto, isArray: true }) items!: ResourceSubmissionResponseDto[];
  @ApiProperty({ type: () => CursorPageInfoDto }) page!: CursorPageInfoDto;
}

export class ResourceSubmissionLineCollectionResponseDto {
  @ApiProperty({ type: () => ResourceSubmissionLineResponseDto, isArray: true }) items!: ResourceSubmissionLineResponseDto[];
  @ApiProperty({ type: () => CursorPageInfoDto }) page!: CursorPageInfoDto;
}
