export type StandardEmojiCategoryId =
  | 'smileys'
  | 'gestures'
  | 'nature'
  | 'food'
  | 'activities'
  | 'symbols';

export interface StandardEmojiItem {
  char: string;
  shortcode: string;
  keywords: string[];
  category: StandardEmojiCategoryId;
}

export const STANDARD_EMOJI_CATEGORIES: ReadonlyArray<{
  id: StandardEmojiCategoryId;
  label: string;
}> = [
  { id: 'smileys', label: 'Смайлы' },
  { id: 'gestures', label: 'Жесты' },
  { id: 'nature', label: 'Природа' },
  { id: 'food', label: 'Еда' },
  { id: 'activities', label: 'Игры и спорт' },
  { id: 'symbols', label: 'Символы' },
];

type RawEmojiSpec = [number | number[], string, string[], StandardEmojiCategoryId];

const RAW_EMOJIS: RawEmojiSpec[] = [
  // Smileys
  [0x1f600, 'grinning', ['smile', 'happy', 'улыбка', 'радость'], 'smileys'],
  [0x1f604, 'smile', ['happy', 'улыбка', 'смех'], 'smileys'],
  [0x1f602, 'joy', ['lol', 'laugh', 'смех', 'слезы', 'ржач'], 'smileys'],
  [0x1f923, 'rofl', ['lol', 'laugh', 'катаюсь', 'ржач'], 'smileys'],
  [0x1f609, 'wink', ['подмигивание'], 'smileys'],
  [0x1f60a, 'blush', ['warm', 'смущение', 'улыбка'], 'smileys'],
  [0x1f60d, 'heart_eyes', ['love', 'любовь', 'влюблен'], 'smileys'],
  [0x1f970, 'smiling_face_with_hearts', ['love', 'милота'], 'smileys'],
  [0x1f618, 'kissing_heart', ['kiss', 'поцелуй'], 'smileys'],
  [0x1f60e, 'sunglasses', ['cool', 'крутой', 'очки'], 'smileys'],
  [0x1f929, 'star_struck', ['wow', 'звезды', 'восторг'], 'smileys'],
  [0x1f973, 'partying_face', ['party', 'пати', 'праздник'], 'smileys'],
  [0x1f60f, 'smirk', ['ухмылка', 'хитрый'], 'smileys'],
  [0x1f914, 'thinking', ['hmm', 'думаю', 'мысли'], 'smileys'],
  [0x1f928, 'raised_eyebrow', ['sus', 'сомнение'], 'smileys'],
  [0x1f610, 'neutral_face', ['meh', 'покерфейс'], 'smileys'],
  [0x1f644, 'rolling_eyes', ['закатил', 'глаза'], 'smileys'],
  [0x1f62e, 'open_mouth', ['wow', 'удивление'], 'smileys'],
  [0x1f632, 'astonished', ['shock', 'шок'], 'smileys'],
  [0x1f633, 'flushed', ['смущение', 'красный'], 'smileys'],
  [0x1f97a, 'pleading_face', ['please', 'прошу', 'глазки'], 'smileys'],
  [0x1f622, 'cry', ['sad', 'грусть', 'плачу'], 'smileys'],
  [0x1f62d, 'sob', ['cry', 'рыдаю', 'грусть'], 'smileys'],
  [0x1f624, 'triumph', ['angry', 'злость'], 'smileys'],
  [0x1f621, 'rage', ['mad', 'ярость', 'злой'], 'smileys'],
  [0x1f92f, 'exploding_head', ['mindblown', 'взрыв', 'мозг'], 'smileys'],
  [0x1f631, 'scream', ['fear', 'крик', 'ужас'], 'smileys'],
  [0x1f605, 'sweat_smile', ['nervous', 'нервный', 'пот'], 'smileys'],
  [0x1f917, 'hugging', ['hug', 'обнимашки'], 'smileys'],
  [0x1f92d, 'hand_over_mouth', ['oops', 'ой', 'хихи'], 'smileys'],
  [0x1fae1, 'saluting_face', ['salute', 'честь', 'салют'], 'smileys'],
  [0x1fae0, 'melting_face', ['melt', 'таю'], 'smileys'],
  [0x1f634, 'sleeping', ['sleep', 'сплю', 'сон'], 'smileys'],
  [0x1f913, 'nerd', ['geek', 'ботан', 'очки'], 'smileys'],
  [0x1f921, 'clown', ['клоун'], 'smileys'],
  [0x1f47b, 'ghost', ['призрак'], 'smileys'],
  [0x1f480, 'skull', ['dead', 'череп', 'умер'], 'smileys'],
  [0x1f47e, 'space_invader', ['game', 'пришелец', 'ретро'], 'smileys'],
  [0x1f916, 'robot', ['bot', 'ai', 'робот', 'агент'], 'smileys'],
  [0x1f4a9, 'poop', ['какашка'], 'smileys'],

  // Gestures
  [0x1f44d, 'thumbsup', ['ok', 'yes', 'класс', 'лайк'], 'gestures'],
  [0x1f44e, 'thumbsdown', ['no', 'дизлайк'], 'gestures'],
  [0x1f44f, 'clap', ['bravo', 'аплодисменты', 'хлопки'], 'gestures'],
  [0x1f64c, 'raised_hands', ['hooray', 'ура', 'руки'], 'gestures'],
  [0x1f64f, 'pray', ['thanks', 'please', 'спасибо', 'прошу'], 'gestures'],
  [0x1f91d, 'handshake', ['deal', 'рукопожатие', 'договорились'], 'gestures'],
  [0x1f44c, 'ok_hand', ['ok', 'ок', 'отлично'], 'gestures'],
  [[0x270c, 0xfe0f], 'v', ['peace', 'мир', 'победа'], 'gestures'],
  [0x1f91e, 'crossed_fingers', ['luck', 'удача', 'пальцы'], 'gestures'],
  [0x1f918, 'metal', ['rock', 'рок', 'коза'], 'gestures'],
  [0x1f44b, 'wave', ['hi', 'bye', 'привет', 'пока'], 'gestures'],
  [0x1f4aa, 'muscle', ['strong', 'сила', 'мощь'], 'gestures'],
  [0x1f440, 'eyes', ['look', 'глаза', 'смотрю'], 'gestures'],
  [0x1f9e0, 'brain', ['smart', 'мозг', 'ум'], 'gestures'],
  [0x1f926, 'facepalm', ['фейспалм'], 'gestures'],
  [0x1f937, 'shrug', ['пожимаю', 'хз'], 'gestures'],

  // Nature
  [0x1f525, 'fire', ['lit', 'hot', 'огонь', 'жара'], 'nature'],
  [0x2728, 'sparkles', ['magic', 'искры', 'магия'], 'nature'],
  [0x2b50, 'star', ['звезда'], 'nature'],
  [0x1f31f, 'star2', ['glow', 'звезда'], 'nature'],
  [0x26a1, 'zap', ['fast', 'lightning', 'молния', 'быстро'], 'nature'],
  [0x1f4a5, 'boom', ['explosion', 'бум', 'взрыв'], 'nature'],
  [0x1f308, 'rainbow', ['радуга'], 'nature'],
  [[0x2600, 0xfe0f], 'sunny', ['sun', 'солнце'], 'nature'],
  [0x1f319, 'moon', ['night', 'луна', 'ночь'], 'nature'],
  [0x1f431, 'cat', ['кот', 'кошка'], 'nature'],
  [0x1f436, 'dog', ['пес', 'собака'], 'nature'],
  [0x1f98a, 'fox', ['лиса'], 'nature'],
  [0x1f438, 'frog', ['pepe', 'лягушка'], 'nature'],
  [0x1f989, 'owl', ['сова'], 'nature'],
  [0x1f41b, 'bug', ['баг', 'жук'], 'nature'],
  [0x1f984, 'unicorn', ['единорог'], 'nature'],
  [0x1f340, 'four_leaf_clover', ['luck', 'клевер', 'удача'], 'nature'],
  [0x1f335, 'cactus', ['кактус'], 'nature'],

  // Food
  [0x2615, 'coffee', ['кофе', 'кафе'], 'food'],
  [0x1f375, 'tea', ['чай'], 'food'],
  [0x1f37a, 'beer', ['пиво'], 'food'],
  [0x1f37b, 'beers', ['cheers', 'чокаемся', 'пиво'], 'food'],
  [0x1f355, 'pizza', ['пицца'], 'food'],
  [0x1f354, 'burger', ['бургер'], 'food'],
  [0x1f35f, 'fries', ['картошка', 'фри'], 'food'],
  [0x1f32e, 'taco', ['тако'], 'food'],
  [0x1f363, 'sushi', ['суши'], 'food'],
  [0x1f35c, 'ramen', ['рамен', 'лапша'], 'food'],
  [0x1f370, 'cake', ['торт'], 'food'],
  [0x1f369, 'doughnut', ['пончик'], 'food'],
  [0x1f36a, 'cookie', ['печенька'], 'food'],
  [0x1f37f, 'popcorn', ['попкорн'], 'food'],
  [0x1f349, 'watermelon', ['арбуз'], 'food'],
  [0x1f353, 'strawberry', ['клубника'], 'food'],

  // Activities
  [0x1f389, 'tada', ['party', 'конфетти', 'ура', 'праздник'], 'activities'],
  [0x1f38a, 'confetti_ball', ['party', 'конфетти'], 'activities'],
  [0x1f3c6, 'trophy', ['win', 'кубок', 'победа'], 'activities'],
  [0x1f947, 'first_place', ['gold', 'золото', 'первый'], 'activities'],
  [0x1f3af, 'dart', ['target', 'цель', 'в точку'], 'activities'],
  [0x1f3ae, 'video_game', ['game', 'геймпад', 'игра'], 'activities'],
  [0x1f3b2, 'game_die', ['dice', 'рандом', 'кубик'], 'activities'],
  [0x1f680, 'rocket', ['ship', 'launch', 'ракета', 'поехали'], 'activities'],
  [0x1f3b5, 'musical_note', ['music', 'музыка'], 'activities'],
  [0x1f3a7, 'headphones', ['audio', 'наушники'], 'activities'],
  [0x1f3a4, 'microphone', ['mic', 'микрофон'], 'activities'],
  [0x1f4bb, 'computer', ['code', 'dev', 'ноут', 'код'], 'activities'],
  [0x1f4f1, 'iphone', ['phone', 'телефон'], 'activities'],
  [0x1f3ac, 'clapper', ['stream', 'видео'], 'activities'],

  // Symbols
  [[0x2764, 0xfe0f], 'heart', ['love', 'сердце', 'любовь'], 'symbols'],
  [0x1f9e1, 'orange_heart', ['сердце', 'оранжевое'], 'symbols'],
  [0x1f49a, 'green_heart', ['сердце', 'зеленое'], 'symbols'],
  [0x1f499, 'blue_heart', ['сердце', 'синее'], 'symbols'],
  [0x1f49c, 'purple_heart', ['сердце', 'фиолетовое'], 'symbols'],
  [0x1f494, 'broken_heart', ['разбитое', 'сердце'], 'symbols'],
  [0x1f4af, '100', ['perfect', 'сотка', 'идеально'], 'symbols'],
  [0x2705, 'white_check_mark', ['done', 'ok', 'готово', 'галочка'], 'symbols'],
  [0x274c, 'x', ['no', 'error', 'крест', 'ошибка'], 'symbols'],
  [[0x26a0, 0xfe0f], 'warning', ['alert', 'внимание'], 'symbols'],
  [0x2757, 'exclamation', ['важно'], 'symbols'],
  [0x2753, 'question', ['вопрос'], 'symbols'],
  [0x1f4a1, 'bulb', ['idea', 'идея'], 'symbols'],
  [0x1f6a8, 'rotating_light', ['siren', 'тревога', 'мигалка'], 'symbols'],
  [0x1f512, 'lock', ['secure', 'замок'], 'symbols'],
  [0x1f511, 'key', ['ключ'], 'symbols'],
  [0x1f527, 'wrench', ['fix', 'инструмент', 'фикс'], 'symbols'],
  [0x1f4e6, 'package', ['build', 'пакет', 'релиз'], 'symbols'],
  [0x1f4cc, 'pushpin', ['pin', 'закреп'], 'symbols'],
  [0x1f4ac, 'speech_balloon', ['chat', 'чат', 'сообщение'], 'symbols'],
];

export const STANDARD_EMOJIS: StandardEmojiItem[] = RAW_EMOJIS.map(
  ([codepoints, shortcode, keywords, category]) => ({
    char: Array.isArray(codepoints)
      ? String.fromCodePoint(...codepoints)
      : String.fromCodePoint(codepoints),
    shortcode,
    keywords,
    category,
  }),
);
