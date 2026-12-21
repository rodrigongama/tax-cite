import {
  BadGatewayException,
  BadRequestException,
  Body,
  Controller,
  Post,
} from '@nestjs/common';
import { errorMessage } from '../llm/errors.js';
import { AnswerService, REVIEW_NOTE } from './answer.service.js';

@Controller('answer')
export class AnswerController {
  constructor(private readonly answers: AnswerService) {}

  /** POST /answer { "question": "..." } */
  @Post()
  async answer(@Body() body: { question?: unknown }) {
    const question = body?.question;
    if (typeof question !== 'string' || !question.trim()) {
      throw new BadRequestException('Send "question" as a non-empty string.');
    }
    if (question.length > 2000) {
      throw new BadRequestException(
        '"question" is limited to 2000 characters.',
      );
    }
    try {
      return {
        ...(await this.answers.answer(question)),
        reviewNote: REVIEW_NOTE,
      };
    } catch (error) {
      throw new BadGatewayException(errorMessage(error));
    }
  }
}
