import { Controller, Get, Query } from '@nestjs/common';
import { Public } from '../common/decorators';
import { SearchAgentsParams, SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(private readonly search: SearchService) {}

  /** 游客可搜索（设计文档 §三：游客可搜索公开商品） */
  @Public()
  @Get('agents')
  agents(@Query() query?: SearchAgentsParams) {
    return this.search.searchAgents(query ?? {});
  }
}
