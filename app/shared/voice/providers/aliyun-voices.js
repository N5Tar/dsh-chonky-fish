// Selected system voices from the official catalog, checked 2026-11-29.
// This is a documented catalog, not an account discovery or connectivity check.
export const ALIYUN_VOICE_SOURCE = 'https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list'
const shared = [
  ['longanhuan_v3.1', '龙安欢', '女声，多语种与方言'],
  ['longanlingxin_v3.1', '龙安灵心', '女声，多语种与方言'],
  ['longanfengyue_v3.1', '龙安风悦', '女声，多语种与方言'],
  ['xunanchuan_v3.1', '许南川', '男声，多语种与方言'],
]
const flashBeijing = [
  ['qiaoxiaojiao_v3.1', '乔小娇', '女声，俏丽可爱'],
  ['wenhuaiqing_v3.1', '温怀清', '女声，清亮柔和'],
  ['linxiaoling_v3.1', '林小灵', '女声，甜妹'],
  ['longfeifei_v3.1', '龙菲菲', '女声，社交陪伴'],
  ['longyan_v3.1', '龙颜', '女声，温暖自然'],
  ['yuxiaoyun_v3.1', '于小云', '女声，元气自然'],
]
export function aliyunVoices({ modelId, region }) {
  return [...shared, ...(modelId === 'qwen-audio-3.1-tts-flash' && region === 'cn-beijing' ? flashBeijing : [])].map(([id, name, description]) => ({ id, name, description, language: 'zh-CN', sample: null, source: ALIYUN_VOICE_SOURCE, verifiedAt: null, catalogSource: 'official-documentation' }))
}
