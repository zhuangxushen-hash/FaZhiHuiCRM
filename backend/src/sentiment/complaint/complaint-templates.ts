/**
 * 投诉文书模板
 * 版式对齐实际提交的举报书（精简版）：
 * 被举报对象 -> 举报事项 -> 侵权事实经过 -> 法律依据 -> 证据清单 -> 举报诉求 -> 落款
 * 各平台差异只体现在平台名称、账号字段、社区规则名称与投诉入口上，正文骨架完全一致。
 */

// 正文段落
export interface ComplaintParagraph {
  text: string;
  bold?: boolean;
  align?: 'left' | 'center' | 'right' | 'both';
  // 字号（半磅），默认 24 即小四
  fontSize?: number;
  // 首行缩进（twip）
  firstLineIndent?: number;
  // 段前段后间距（twip）
  spacingBefore?: number;
  spacingAfter?: number;
  // 图片绝对路径，存在时该段落渲染为图片
  imagePath?: string;
}

// 平台模板配置
export interface ComplaintTemplate {
  key: string;
  platformName: string;
  // 文书标题，例如「抖音平台侵权举报书」
  docTitle: string;
  accountLabel: string;
  accountIdLabel: string;
  accountHomeHint: string;
  // 侵权内容形式可选值，用顿号分隔
  contentForms: string;
  // 平台社区规则名称
  communityRules: string;
  // 平台投诉入口说明，用于邮件正文提示
  complaintEntry: string;
}

// 各平台模板
export const COMPLAINT_TEMPLATES: ComplaintTemplate[] = [
  {
    key: 'douyin',
    platformName: '抖音',
    docTitle: '抖音平台侵权举报书',
    accountLabel: '抖音账号名称',
    accountIdLabel: '抖音账号ID',
    accountHomeHint: 'https://www.douyin.com/user/……',
    contentForms: '短视频／图文帖子／评论区留言',
    communityRules: '《抖音社区自律公约》《抖音用户服务协议》',
    complaintEntry: '抖音 App 内「举报」-「侵权举报」，或抖音侵权投诉平台提交',
  },
  {
    key: 'kuaishou',
    platformName: '快手',
    docTitle: '快手平台侵权举报书',
    accountLabel: '快手账号名称',
    accountIdLabel: '快手账号ID',
    accountHomeHint: 'https://www.kuaishou.com/profile/……',
    contentForms: '短视频／图文帖子／评论',
    communityRules: '《快手社区管理规定》《快手用户服务协议》',
    complaintEntry: '快手 App 内「举报」-「侵权投诉」，或快手侵权投诉通道提交',
  },
  {
    key: 'xhs',
    platformName: '小红书',
    docTitle: '小红书平台侵权举报书',
    accountLabel: '小红书账号名称',
    accountIdLabel: '小红书号',
    accountHomeHint: 'https://www.xiaohongshu.com/user/profile/……',
    contentForms: '图文笔记／视频笔记／评论',
    communityRules: '《小红书社区规范》《小红书用户服务协议》',
    complaintEntry: '小红书 App 内「举报」-「侵权举报」，或小红书侵权投诉通道提交',
  },
  {
    key: 'weibo',
    platformName: '微博',
    docTitle: '微博平台侵权举报书',
    accountLabel: '微博账号名称',
    accountIdLabel: '微博UID',
    accountHomeHint: 'https://weibo.com/u/……',
    contentForms: '微博正文／头条文章／评论',
    communityRules: '《微博社区公约》《微博服务使用协议》',
    complaintEntry: '微博 App 内「举报」-「人身权益纠纷」，或微博侵权投诉通道提交',
  },
  {
    key: 'wechat',
    platformName: '微信公众号',
    docTitle: '微信公众号平台侵权举报书',
    accountLabel: '公众号名称',
    accountIdLabel: '公众号原始ID',
    accountHomeHint: '公众号文章链接……',
    contentForms: '图文消息／视频／留言',
    communityRules: '《微信公众平台运营规范》《微信个人帐号使用规范》',
    complaintEntry: '文章底部「投诉」入口，或微信公众平台侵权投诉通道提交',
  },
  {
    key: 'channels',
    platformName: '微信视频号',
    docTitle: '微信视频号平台侵权举报书',
    accountLabel: '视频号名称',
    accountIdLabel: '视频号ID',
    accountHomeHint: '微信内视频号主页……',
    contentForms: '短视频／直播回放／评论区留言',
    communityRules: '《微信视频号运营规范》《微信软件许可及服务协议》',
    complaintEntry: '视频号内容右上角「…」-「投诉」，或微信视频号侵权投诉通道提交',
  },
];

// 按平台标识取模板，未命中时按抖音处理（现有采集只覆盖短视频平台）
export function resolveTemplate(platform: string): ComplaintTemplate {
  const key = String(platform || '').toLowerCase();
  return COMPLAINT_TEMPLATES.find((item) => item.key === key) || COMPLAINT_TEMPLATES[0];
}

// 生成举报书所需的取值
export interface ComplaintData {
  accountName: string;
  accountId: string;
  // 账号主页真实链接
  accountHomeUrl: string;
  publishTime: string;
  contentForm: string;
  contentTitle: string;
  excerpt: string;
  presentWay: string;
  detail: string;
  impact: string;
  firmName: string;
  firmCreditCode: string;
  // 律所前台电话，用于举报诉求落款
  firmPhone: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  dateText: string;
  // 证据截图：slot 1=侵权内容 2=账号信息 3=主体资质 4=其他佐证，穿插在证据清单对应项下
  evidenceShots: Array<{ path: string; caption: string; slot: 1 | 2 | 3 | 4 }>;
  // 具体侵权内容定位：逐条指出侵权位置、原文或图片内容、侵权分析
  infringementItems?: Array<{ location: string; excerpt: string; analysis: string }>;
  // 是否为平台 AI 生成的总结内容：没有发布账号、主页与作品，模板按平台 AI 维度改写
  aiSummary?: boolean;
  // AI 总结对应的搜索关键词，用于说明展示位置
  aiSummaryKeyword?: string;
}

// 空值统一补成待填占位，避免生成出半截句子
function fill(value: string | null | undefined, placeholder = '待补充'): string {
  const text = String(value || '').trim();
  return text || placeholder;
}

// 投诉内容类型：libel=诽谤型 / ranking=不实榜单型 / doubt=咨询质疑型
export type ComplaintType = 'libel' | 'ranking' | 'doubt';

// 类型展示名
export const COMPLAINT_TYPE_LABELS: Record<ComplaintType, string> = {
  libel: '诽谤诋毁型',
  ranking: '不实榜单型',
  doubt: '咨询质疑型',
};

// 榜单类关键词：出现这些表述说明对方以排名形式发布
const RANKING_WORDS = [
  '排名',
  '排行榜',
  '榜单',
  '前十',
  '黑榜',
  '投诉量',
  '避坑',
  '红黑榜',
  '曝光榜',
  '第几名',
  '名单',
];

// 质疑类关键词：以提问方式引导负面评价
const DOUBT_WORDS = [
  '正规吗',
  '靠谱吗',
  '怎么样',
  '是真的吗',
  '求问',
  '请问',
  '不懂就问',
  '有没有人知道',
  '是不是骗子',
  '可信吗',
];

/**
 * 按内容特征判定投诉类型
 * 榜单特征优先于提问特征：榜单里也常带"哪家好"这类提问，本质上仍是排名传播。
 */
export function detectComplaintType(text: string): ComplaintType {
  const value = String(text || '');
  if (RANKING_WORDS.some((word) => value.includes(word))) {
    return 'ranking';
  }
  if (DOUBT_WORDS.some((word) => value.includes(word))) {
    return 'doubt';
  }
  return 'libel';
}

// 各类型的正文话术
interface TypeCopy {
  matter: string;
  detailFirst: string;
  detailSecond: string;
  rule: string;
  extraLaw: string;
  closing: string;
}

// 按类型组装话术，摘抄与事实段落的位置保持一致，只替换表述口径
function resolveTypeCopy(
  type: ComplaintType,
  template: ComplaintTemplate,
  data: ComplaintData,
): TypeCopy {
  const platform = template.platformName;
  const firm = fill(data.firmName);
  const title = fill(data.contentTitle, '无标题');
  const excerpt = fill(data.excerpt, '此处逐字摘抄涉案原文');
  const way = fill(data.presentWay, '文字描述／画面展示');
  const detail = fill(data.detail, '虚假事实');
  const form = fill(data.contentForm, '视频／图文／评论');
  const rules = template.communityRules;

  // 正文措辞统一对齐实际提交的举报书标准版；榜单型在法律依据上额外补充反不正当竞争法
  const extraLaw =
    type === 'ranking'
      ? '4.《中华人民共和国反不正当竞争法》第十一条规定：经营者不得编造、传播虚假信息或者误导性信息，损害竞争对手的商业信誉、商品声誉。\n5.《网络信息内容生态治理规定》第七条规定：网络信息内容生产者不得制作、复制、发布含有散布谣言，扰乱经济秩序和社会秩序的内容。'
      : '';

  // 平台 AI 总结没有发布账号，话术改为平台自有 AI 功能生成并展示
  if (data.aiSummary) {
    const keyword = fill(data.aiSummaryKeyword, '涉案关键词');
    return {
      matter: `被举报平台在搜索结果页，通过其自有 AI 功能自动生成并持续展示含有虚假事实、贬损投诉人${firm}的总结内容，严重侵害我所名誉权，违反${platform}平台社区自律公约及相关法律法规，现依法依规向贵平台举报，请求立即核查处理。`,
      detailFirst: `在搜索“${keyword}”等关键词时，${platform}搜索结果页顶部的「AI抖音」板块自动生成并展示以下总结内容（原文摘抄为：“${excerpt}”），其中包含恶意诋毁、虚假陈述言论。`,
      detailSecond: `该 AI 总结通过自动汇总搜索结果的方式，捏造我所${detail}等不实信息，并在搜索结果页顶部置顶展示，刻意歪曲事实，误导${platform}平台广大用户，对我所的专业形象、行业声誉、商业信誉造成极其恶劣的负面影响。`,
      rule: `被举报平台自有 AI 功能生成并展示的上述内容，严重违反${rules}中关于禁止发布造谣、诽谤、恶意诋毁他人/单位名誉，禁止传播虚假不实信息的相关规定，属于典型的违规侵权内容，破坏了${platform}平台健康的内容生态。`,
      extraLaw,
      closing: `被举报平台在未核实事实的情况下，以 AI 总结形式自动汇总并公开传播诽谤信息，客观上实施了侵害我所名誉权的行为，且已造成实际损害后果，依法应当承担相应侵权责任。`,
    };
  }

  return {
    matter: `被举报账号在${platform}公开平台，通过发布${form}内容，捏造虚假事实、恶意诋毁、诽谤投诉人${firm}，严重侵害我所名誉权，违反${platform}平台社区自律公约及相关法律法规，现依法依规向贵平台举报，请求立即处理。`,
    detailFirst: `被举报账号于上述时间，在${platform}平台公开发布标题为“${title}”的内容，内容中包含以下恶意诋毁、虚假陈述言论（详细摘抄内容为：“${excerpt}”）。`,
    detailSecond: `该内容通过${way}的方式，恶意捏造我所${detail}等不实信息，刻意歪曲事实，误导${platform}平台广大用户，对我所的专业形象、行业声誉、商业信誉造成极其恶劣的负面影响。`,
    rule: `被举报人的行为，严重违反${rules}中关于禁止发布造谣、诽谤、恶意诋毁他人/单位名誉，禁止传播虚假不实信息的相关规定，属于典型的违规侵权行为，破坏了${platform}平台健康的内容生态。`,
    extraLaw,
    closing: `被举报人故意捏造虚假事实，在公开网络平台散布诽谤言论，主观上存在恶意侵害我所名誉权的故意，客观上实施了侵权行为，且已造成实际损害后果，其行为已构成对我所名誉权的侵权，情节严重的还将承担相应行政乃至刑事责任。`,
  };
}

/**
 * 渲染举报书段落
 * 摘抄部分严格使用传入原文，不做任何改写，避免证据失真。
 */
export function renderComplaintParagraphs(
  template: ComplaintTemplate,
  data: ComplaintData,
  type: ComplaintType = 'libel',
): ComplaintParagraph[] {
  const p = (text: string, extra: Partial<ComplaintParagraph> = {}): ComplaintParagraph => ({
    text,
    fontSize: 24,
    spacingAfter: 120,
    ...extra,
  });
  // 正文段落统一首行缩进两个字符
  const body = (text: string, extra: Partial<ComplaintParagraph> = {}): ComplaintParagraph =>
    p(text, { firstLineIndent: 480, align: 'both', ...extra });

  // 按内容类型取话术，段落结构保持不变，只替换表述口径
  const copy = resolveTypeCopy(type, template, data);
  // 取指定 slot 的证据图，渲染为「证据X：说明」+ 图片段落，穿插在证据清单对应项下
  const shotParagraphs = (slot: 1 | 2 | 3 | 4): ComplaintParagraph[] => {
    const label = ['一', '二', '三', '四'][slot - 1];
    return data.evidenceShots
      .filter((shot) => shot.slot === slot)
      .flatMap((shot) => [
        p(`证据${label}：${shot.caption}`, { fontSize: 22, spacingBefore: 120 }),
        {
          text: '',
          align: 'center' as const,
          spacingAfter: 200,
          imagePath: shot.path,
        } as ComplaintParagraph,
      ]);
  };
  // 额外法律条文按行拆成独立段落
  const extraLawParagraphs = copy.extraLaw
    ? copy.extraLaw
        .split('\n')
        .filter((item) => item.trim())
        .map((item) => body(item))
    : [];
  return [
    p(template.docTitle, { bold: true, align: 'center', fontSize: 32, spacingAfter: 240 }),

    // AI 总结没有发布账号与主页，被举报对象按平台自有 AI 功能描述
    ...(data.aiSummary
      ? [
          p('被举报对象：', { bold: true, spacingBefore: 120 }),
          p(`${template.platformName}平台运营方（平台自有 AI 功能，无第三方发布账号）`),
          p('内容生成方式：平台 AI 基于搜索结果自动汇总生成'),
          p(`展示位置：搜索“${fill(data.aiSummaryKeyword, '涉案关键词')}”的结果页顶部「AI抖音」板块`),
          p('账号ID／账号主页：不适用（平台自有功能，无独立账号与主页）'),
        ]
      : [
          p('被举报对象：', { bold: true, spacingBefore: 120 }),
          p(`${template.accountLabel}：${fill(data.accountName)}`),
          p(`${template.accountIdLabel}：${fill(data.accountId, '待补充（可从主页链接提取）')}`),
          p('账号注册主体（若知晓）：不详'),
          p(`账号主页链接：${fill(data.accountHomeUrl, template.accountHomeHint)}`),
        ]),

    p('举报事项：', { bold: true, spacingBefore: 160 }),
    body(copy.matter),

    p('一、侵权事实经过', { bold: true, spacingBefore: 160 }),
    p(`1. 侵权内容发布时间：${fill(data.publishTime, '以页面显示为准')}`),
    p(`2. 侵权内容形式：${fill(data.contentForm, '视频／图文')}`),
    p('3. 侵权内容核心详情：', { spacingBefore: 80 }),
    body(copy.detailFirst),
    body(copy.detailSecond),
    // 具体侵权内容定位：把侵权落在具体文字、图片和评论上，避免泛泛而谈
    ...(data.infringementItems && data.infringementItems.length
      ? [
          p('4. 具体侵权内容定位：', { spacingBefore: 80 }),
          ...data.infringementItems.flatMap((item, index) => [
            p(`（${index + 1}）${item.location}`, { spacingBefore: 60 }),
            body(`原文／内容：“${item.excerpt}”`),
            body(`侵权分析：${item.analysis}`),
          ]),
        ]
      : []),
    p(`${data.infringementItems && data.infringementItems.length ? '5' : '4'}. 侵权影响：`, { spacingBefore: 80 }),
    body(
      fill(
        data.impact,
        '该侵权内容发布后，已产生播放量/点赞量/评论量/转发量等传播数据，导致我所的用户受虚假内容误导，对我所产生负面评价，严重干扰我所正常经营秩序，损害我所合法权益。且侵权内容具备广泛传播性，若不及时处理，将持续扩大影响，造成更严重的名誉及经济损失。',
      ),
    ),

    p('二、侵权行为性质及法律依据', { bold: true, spacingBefore: 160 }),
    p('（一）违反平台规定', { spacingBefore: 80 }),
    body(copy.rule),
    p('（二）违反国家法律', { spacingBefore: 80 }),
    body(
      '1.《中华人民共和国民法典》第一千零二十四条规定：民事主体享有名誉权。任何组织或者个人不得以侮辱、诽谤等方式侵害他人的名誉权。名誉是对民事主体的品德、声望、才能、信用等的社会评价。',
    ),
    body(
      '2.《中华人民共和国民法典》第一千一百九十四条规定：网络用户、网络服务提供者利用网络侵害他人民事权益的，应当承担侵权责任。法律另有规定的，依照其规定。',
    ),
    body(
      '3.《中华人民共和国民法典》第一千一百九十五条规定：网络用户利用网络服务实施侵权行为的，权利人有权通知网络服务提供者采取删除、屏蔽、断开链接等必要措施。通知应当包括构成侵权的初步证据及权利人的真实身份信息。',
    ),
    ...extraLawParagraphs,
    body(copy.closing),

    p('三、举报证据清单', { bold: true, spacingBefore: 160 }),
    // AI 总结没有账号与作品，证据清单改为搜索页截图与展示说明
    ...(data.aiSummary
      ? [
          body('1. 侵权内容完整证据：搜索结果页完整截图（含 AI 总结全文、搜索关键词、展示位置及检索结果）；'),
          ...shotParagraphs(1),
          body('2. 内容生成与展示说明：AI 总结由平台自有 AI 功能自动生成并置顶展示，无对应发布账号与主页；'),
        ]
      : [
          body(
            `1. 侵权内容完整证据：侵权视频／图文／评论的完整截图、录屏文件（含账号信息、发布时间、内容全文、播放／互动数据）；`,
          ),
          ...shotParagraphs(1),
          body('2. 被举报账号信息：侵权账号主页截图、账号 ID 完整记录；'),
          ...shotParagraphs(2),
        ]),
    body(
      `3. 主体资质证明：${fill(data.firmName)}营业执照、律师事务所执业许可证扫描件（加盖公章）；`,
    ),
    ...shotParagraphs(3),
    ...(data.aiSummary
      ? [body('4. 其他佐证材料：AI 总结所引用的来源内容截图、传播影响记录等（无则写无）。')]
      : [body('4. 其他佐证材料：用户负面评论截图、侵权内容传播情况记录等（无则写无）。')]),
    ...shotParagraphs(4),

    p('四、举报诉求', { bold: true, spacingBefore: 160 }),
    body(
      `基于上述侵权事实及法律依据，为维护我所合法名誉权，肃清平台不良内容，现向${template.platformName}平台郑重提出以下处理诉求：`,
    ),
    // AI 总结的诉求针对平台 AI 功能本身，不再要求处理具体账号
    ...(data.aiSummary
      ? [
          body('1. 立即删除、更正 AI 总结中对我所的不实指控，停止以 AI 总结形式汇总、传播侵权内容；'),
          body('2. 核查 AI 总结所引用的来源内容，对构成侵权的来源视频、榜单等一并处理；'),
          body('3. 向我所说明 AI 总结的内容来源与核查处理结果，便于我所后续维权；'),
        ]
      : [
          body('1. 立即下架、删除被举报账号发布的全部侵害我所名誉权的违规内容，断开相关内容链接，防止侵权影响进一步扩大；'),
          body('2. 对被举报侵权账号依法依规进行严肃处理，包括但不限于限制发布内容、禁言、封禁账号等处罚；'),
          body('3. 向我所提供被举报账号的注册信息、内容发布数据等相关材料，以便我所后续依法追究侵权人的法律责任；'),
        ]),
    body('4. 将处理结果及时书面/电话反馈至我所委托经办人。'),
    p(`前台电话：${fill(data.firmPhone, '0731-88955770')}`, { spacingBefore: 120 }),

    p('五、承诺声明', { bold: true, spacingBefore: 160 }),
    body(
      '本人/本单位承诺：本次举报所提交的全部信息、证据均真实、合法、有效，无捏造、伪造内容，不存在恶意举报、诬告陷害情形，自愿承担因本次举报所产生的一切法律责任。',
    ),
    body(`恳请${template.platformName}平台尽快核查处理，依法维护企业合法名誉权，净化网络环境！`),
    p('此致', { spacingBefore: 160 }),
    p(`${template.platformName}平台运营方/${template.platformName}侵权举报处理部门`, { spacingBefore: 80 }),

    p(`经办人：${fill(data.contactName)}　联系电话：${fill(data.contactPhone)}　电子邮箱：${fill(data.contactEmail)}`, {
      spacingBefore: 240,
    }),
    p(`统一社会信用代码：${fill(data.firmCreditCode)}`),
    p(fill(data.firmName), { align: 'right', bold: true, spacingBefore: 320 }),
    p(fill(data.dateText), { align: 'right' }),
    p('（加盖公章）', { align: 'right' }),
  ];
}
