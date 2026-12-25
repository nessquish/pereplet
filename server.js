const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const ROOT = __dirname;
const PORT = Number(process.env.PORT || 3000);
const demoMode = process.argv.includes('--demo');
const dataDir = demoMode ? path.join(ROOT, 'data', 'demo') : path.join(ROOT, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new DatabaseSync(path.join(dataDir, 'polka.sqlite'));
db.exec(`PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
 token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS books (
 id INTEGER PRIMARY KEY, title TEXT NOT NULL, author TEXT NOT NULL, year INTEGER NOT NULL,
 genre TEXT NOT NULL, description TEXT NOT NULL, color TEXT NOT NULL DEFAULT '#d7e8d1',
 reading_status TEXT NOT NULL DEFAULT 'planned', progress INTEGER NOT NULL DEFAULT 0,
 cover_image TEXT,
 owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS favorites (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id, book_id)
);
CREATE TABLE IF NOT EXISTS reading_list (
 user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 status TEXT NOT NULL DEFAULT 'planned', progress INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id, book_id)
);
CREATE INDEX IF NOT EXISTS books_genre_idx ON books(genre);
CREATE INDEX IF NOT EXISTS books_title_idx ON books(title);`);

const bookColumns = new Set(db.prepare('PRAGMA table_info(books)').all().map(row => row.name));
if (!bookColumns.has('reading_status')) db.exec("ALTER TABLE books ADD COLUMN reading_status TEXT NOT NULL DEFAULT 'planned'");
if (!bookColumns.has('progress')) db.exec('ALTER TABLE books ADD COLUMN progress INTEGER NOT NULL DEFAULT 0');
if (!bookColumns.has('cover_image')) db.exec('ALTER TABLE books ADD COLUMN cover_image TEXT');
db.prepare("UPDATE books SET cover_image=NULL WHERE cover_image LIKE '/images/%'").run();

const sampleBooks = [
  ['Евгений Онегин', 'Александр Пушкин', 1833, 'Роман в стихах', 'Роман в стихах о Евгении Онегине, Татьяне Лариной и жизни русского дворянства.', '#421817', 'reading', 30, null],
  ['Анна Каренина', 'Лев Толстой', 1878, 'Роман', 'Роман о любви, семье и обществе в России второй половины XIX века.', '#392b26', 'planned', 0, null],
  ['Преступление и наказание', 'Фёдор Достоевский', 1866, 'Роман', 'История Родиона Раскольникова и его нравственной борьбы в Петербурге.', '#5b4842', 'finished', 100, null],
  ['Война и мир', 'Лев Толстой', 1869, 'Роман-эпопея', 'Судьбы нескольких дворянских семей на фоне войн с Наполеоном.', '#78635c', 'planned', 0, null],
  ['Мёртвые души', 'Николай Гоголь', 1842, 'Поэма', 'Путешествие Чичикова по губернским городам и сатирическая картина русской жизни.', '#6c514c', 'finished', 100, null]
];
const legacyNames = ['Дом у маяка','Атлас сумерек','Северный сад','Город между строк','Тихий берег'];
const replaceDemo = db.prepare('UPDATE books SET title=?,author=?,year=?,genre=?,description=?,color=?,reading_status=?,progress=?,cover_image=? WHERE title=? AND owner_id IS NULL');
for (let i=0;i<legacyNames.length;i++) replaceDemo.run(...sampleBooks[i],legacyNames[i]);
const count = db.prepare('SELECT COUNT(*) AS n FROM books').get().n;
const noUserData = db.prepare('SELECT (SELECT COUNT(*) FROM users) AS users, (SELECT COUNT(*) FROM favorites) AS favorites, (SELECT COUNT(*) FROM books WHERE owner_id IS NOT NULL) AS customBooks').get();
if (count && !noUserData.users && !noUserData.favorites && !noUserData.customBooks) {
  db.exec('DELETE FROM books');
}
if (!db.prepare('SELECT COUNT(*) AS n FROM books').get().n) {
  const add = db.prepare('INSERT INTO books(title,author,year,genre,description,color,reading_status,progress,cover_image) VALUES(?,?,?,?,?,?,?,?,?)');
  for (const book of sampleBooks) add.run(...book);
}

const MIME = { '.html':'text/html; charset=utf-8', '.css':'text/css; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.ico':'image/x-icon' };
db.exec(`CREATE TABLE IF NOT EXISTS book_files (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, mime TEXT NOT NULL, content BLOB NOT NULL,
  PRIMARY KEY (book_id,kind)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS book_preferences (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  changes TEXT NOT NULL DEFAULT '{}',
  hidden INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id,book_id)
)`);
db.exec(`CREATE TABLE IF NOT EXISTS user_avatars (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  content BLOB NOT NULL
)`);
if(!db.prepare('PRAGMA table_info(reading_list)').all().some(column=>column.name==='last_opened_at')){
  db.exec('ALTER TABLE reading_list ADD COLUMN last_opened_at INTEGER');
}
const json = (res, status, value, headers={}) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...headers }); res.end(JSON.stringify(value)); };
function body(req, limit = 20000) {
  return new Promise((resolve, reject) => {
    const chunks=[];
    let size=0;
    req.on('data', chunk => {
      size+=chunk.length;
      if(size<=limit)chunks.push(chunk);
    });
    req.on('end', () => {
      if(size>limit)return reject(new Error('Слишком большой запрос'));
      try { resolve(size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { reject(new Error('Неверный формат данных')); }
    });
    req.on('error', reject);
  });
}
function cookie(req, name) {
  const raw = req.headers.cookie || '';
  const part = raw.split(';').map(v => v.trim()).find(v => v.startsWith(name + '='));
  return part ? decodeURIComponent(part.slice(name.length + 1)) : '';
}
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function makePasswordHash(password) {
  const salt=crypto.randomBytes(16).toString('hex');
  return salt+':'+crypto.scryptSync(password,salt,64).toString('hex');
}
function seedDemoAccount() {
  const email = 'reader@test.local';
  db.exec('BEGIN IMMEDIATE');
  try {
    if (!db.prepare('SELECT id FROM users WHERE email=?').get(email)) {
      const {lastInsertRowid: userId} = db.prepare('INSERT INTO users(name,email,password_hash) VALUES(?,?,?)')
        .run('Тестовый читатель', email, makePasswordHash('PerepletTest2026!'));
      const findBook = db.prepare('SELECT id FROM books WHERE title=? AND owner_id IS NULL ORDER BY id LIMIT 1');
      const addReading = db.prepare('INSERT INTO reading_list(user_id,book_id,status,progress,last_opened_at) VALUES(?,?,?,?,?)');
      for (const [title,,,,,,status,progress] of sampleBooks) {
        const book = findBook.get(title);
        if (book) addReading.run(userId, book.id, status, progress, status === 'reading' ? Date.now() : null);
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
function matchesPassword(password,storedHash) {
  if(typeof password!=='string'||password.length>200)return false;
  const [salt,encoded]=storedHash.split(':');
  const expected=Buffer.from(encoded,'hex');
  return expected.length===64&&crypto.timingSafeEqual(crypto.scryptSync(password,salt,64),expected);
}
function userFor(req) {
  const token = cookie(req, 'polka_session');
  if (!token) return null;
  const row = db.prepare(`SELECT u.id,u.name,u.email,u.created_at,EXISTS(SELECT 1 FROM user_avatars a WHERE a.user_id=u.id) AS hasAvatar FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).get(hash(token), Date.now());
  return row || null;
}
function requireUser(req, res) { const user = userFor(req); if (!user) json(res, 401, { error:'Войдите в аккаунт, чтобы продолжить' }); return user; }
function safeBook(row, userId) {
  const isMine=!!userId&&row.owner_id===userId;
  const attachments=isMine?db.prepare('SELECT kind FROM book_files WHERE book_id=?').all(row.id):[];
  const prefs=userId?db.prepare('SELECT changes,hidden FROM book_preferences WHERE user_id=? AND book_id=?').get(userId,row.id):null;
  if(prefs?.hidden)return null;
  return {...row,originalTitle:row.title,...(prefs?JSON.parse(prefs.changes):{}),isFavorite:!!row.isFavorite,isMine,canManage:!!userId,hasFile:attachments.some(file=>file.kind==='file'),hasCover:attachments.some(file=>file.kind==='cover')};
}
function bookRows(userId, search='', genre='', sort='popular', status='') {
  const clauses=[], params=[];
  if (search) { clauses.push('(b.title LIKE ? OR b.author LIKE ?)'); params.push(`%${search}%`,`%${search}%`); }
  if (genre) { clauses.push('b.genre=?'); params.push(genre); }
  if (status && ['planned','reading','finished'].includes(status)) { clauses.push('COALESCE(rl.status,b.reading_status)=?'); params.push(status); }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
  const order = sort === 'new' ? 'b.year DESC, b.id DESC' : sort === 'title' ? 'b.title COLLATE NOCASE ASC' : 'COALESCE(f.popularity,0) DESC, b.id ASC';
  return db.prepare(`SELECT b.*, COALESCE(rl.status,b.reading_status) AS reading_status, COALESCE(rl.progress,b.progress) AS progress, rl.last_opened_at, EXISTS(SELECT 1 FROM favorites mine WHERE mine.book_id=b.id AND mine.user_id=?) AS isFavorite FROM books b LEFT JOIN reading_list rl ON rl.book_id=b.id AND rl.user_id=? LEFT JOIN (SELECT book_id,COUNT(*) popularity FROM favorites GROUP BY book_id) f ON f.book_id=b.id ${where} ORDER BY ${order}`).all(userId || 0,userId || 0,...params).map(row => safeBook(row,userId)).filter(Boolean);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const route = url.pathname;
  try {
    if (route.startsWith('/api/')) {
      const user = userFor(req);
      if (route === '/api/me' && req.method === 'GET') return json(res, 200, { user });
      if (route === '/api/me/avatar' && req.method === 'GET') {
        const avatar=user&&db.prepare('SELECT mime,content FROM user_avatars WHERE user_id=?').get(user.id);
        if(!avatar)return json(res,404,{error:'Аватар не загружен'});
        res.writeHead(200,{'Content-Type':avatar.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        return res.end(Buffer.from(avatar.content));
      }
      if (route === '/api/me' && req.method === 'PATCH') {
        if(!user)return json(res,401,{error:'Войдите в аккаунт'});
        const {name,email,currentPassword,newPassword,avatar}=await body(req,3*1024*1024);
        const trimmed=typeof name==='string'?name.trim():'';
        if(trimmed.length<2||trimmed.length>48)return json(res,400,{error:'Введите имя длиной от 2 до 48 символов'});
        const account=db.prepare('SELECT email,password_hash FROM users WHERE id=?').get(user.id);
        if(!account)return json(res,401,{error:'Войдите в аккаунт'});
        const address=email===undefined?account.email:typeof email==='string'?email.trim().toLowerCase():'';
        if(address.length>160||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address))return json(res,400,{error:'Введите корректную почту'});
        const changePassword=newPassword!==undefined&&newPassword!=='';
        if(changePassword&&(typeof newPassword!=='string'||newPassword.length<8||newPassword.length>200))return json(res,400,{error:'Новый пароль должен содержать от 8 до 200 символов'});
        const sensitive=address!==account.email||changePassword;
        if(sensitive&&!matchesPassword(currentPassword,account.password_hash))return json(res,400,{error:'Укажите верный текущий пароль'});
        if(db.prepare('SELECT id FROM users WHERE email=? AND id<>?').get(address,user.id))return json(res,409,{error:'Эта почта уже используется'});
        const passwordHash=changePassword?makePasswordHash(newPassword):account.password_hash;
        let avatarBytes,avatarMime;
        if(avatar!==undefined){
          if(typeof avatar?.base64!=='string')return json(res,400,{error:'Выберите изображение JPG или PNG'});
          avatarBytes=Buffer.from(avatar.base64,'base64');
          const signature=avatarBytes.subarray(0,8).toString('hex');
          avatarMime=signature.startsWith('ffd8ff')?'image/jpeg':signature==='89504e470d0a1a0a'?'image/png':'';
          if(!avatarMime||avatarBytes.length>2*1024*1024)return json(res,400,{error:'Выберите изображение JPG или PNG до 2 МБ'});
        }
        db.exec('BEGIN');
        try {
          db.prepare('UPDATE users SET name=?,email=?,password_hash=? WHERE id=?').run(trimmed,address,passwordHash,user.id);
          if(avatarBytes)db.prepare('INSERT INTO user_avatars VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,content=excluded.content').run(user.id,avatarMime,avatarBytes);
          if(sensitive)db.prepare('DELETE FROM sessions WHERE user_id=? AND token_hash<>?').run(user.id,hash(cookie(req,'polka_session')));
          db.exec('COMMIT');
        }catch(error){db.exec('ROLLBACK');throw error;}
        return json(res,200,{user:{...user,name:trimmed,email:address,hasAvatar:user.hasAvatar||!!avatarBytes}});
      }
      const attachment=route.match(/^\/api\/books\/(\d+)\/(file|cover)$/);
      if(attachment&&req.method==='GET'){
        const file=db.prepare('SELECT f.mime,f.content FROM book_files f JOIN books b ON b.id=f.book_id WHERE f.book_id=? AND f.kind=? AND b.owner_id=?').get(Number(attachment[1]),attachment[2],user?.id??0);
        if(!file)return json(res,404,{error:'Файл не найден'});
        res.writeHead(200,{'Content-Type':file.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});
        return res.end(Buffer.from(file.content));
      }
      if (route === '/api/genres' && req.method === 'GET') return json(res, 200, { genres: db.prepare('SELECT genre,COUNT(*) count FROM books GROUP BY genre ORDER BY genre').all() });
      if (route === '/api/books' && req.method === 'GET') {
        const books = bookRows(user?.id, (url.searchParams.get('q')||'').trim().slice(0,100), (url.searchParams.get('genre')||'').slice(0,80), url.searchParams.get('sort')||'popular', url.searchParams.get('status')||'');
        const favorites = url.searchParams.get('favorites') === '1';
        return json(res, 200, { books: favorites ? books.filter(b=>b.isFavorite) : books, total: favorites ? books.filter(b=>b.isFavorite).length : books.length });
      }
      if (route === '/api/register' && req.method === 'POST') {
        const input = await body(req); const name = String(input.name||'').trim(); const email = String(input.email||'').trim().toLowerCase(); const password=String(input.password||'');
        if (name.length < 2 || name.length > 48) return json(res,400,{error:'Имя должно содержать от 2 до 48 символов'});
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length>160) return json(res,400,{error:'Введите корректную почту'});
        if (password.length < 8 || password.length > 200) return json(res,400,{error:'Пароль должен содержать не менее 8 символов'});
        if (db.prepare('SELECT id FROM users WHERE email=?').get(email)) return json(res,409,{error:'Аккаунт с такой почтой уже существует'});
        const created=db.prepare('INSERT INTO users(name,email,password_hash) VALUES(?,?,?)').run(name,email,makePasswordHash(password));
        const token=crypto.randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(hash(token),created.lastInsertRowid,Date.now()+30*86400000);
        return json(res,201,{user:{id:Number(created.lastInsertRowid),name,email}},{'Set-Cookie':`polka_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`});
      }
      if (route === '/api/login' && req.method === 'POST') {
        const input=await body(req); const email=String(input.email||'').trim().toLowerCase(); const password=String(input.password||''); const found=db.prepare('SELECT * FROM users WHERE email=?').get(email);
        if(!found||!matchesPassword(password,found.password_hash))return json(res,401,{error:'Почта или пароль не подошли'});
        const token=crypto.randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').run(hash(token),found.id,Date.now()+30*86400000);
        return json(res,200,{user:{id:found.id,name:found.name,email:found.email}},{'Set-Cookie':`polka_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`});
      }
      if (route === '/api/logout' && req.method === 'POST') {
        const token=cookie(req,'polka_session'); if(token) db.prepare('DELETE FROM sessions WHERE token_hash=?').run(hash(token));
        return json(res,200,{ok:true},{'Set-Cookie':'polka_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'});
      }
      const fav=route.match(/^\/api\/books\/(\d+)\/favorite$/);
      if(fav && req.method==='POST') { if(!requireUser(req,res)) return; const id=Number(fav[1]); if(!db.prepare('SELECT id FROM books WHERE id=?').get(id)) return json(res,404,{error:'Книга не найдена'}); db.prepare('INSERT OR IGNORE INTO favorites(user_id,book_id) VALUES(?,?)').run(user.id,id); return json(res,200,{isFavorite:true}); }
      if(fav && req.method==='DELETE') { if(!requireUser(req,res)) return; db.prepare('DELETE FROM favorites WHERE user_id=? AND book_id=?').run(user.id,Number(fav[1])); return json(res,200,{isFavorite:false}); }
      if(route==='/api/books' && req.method==='POST') {
        if(!requireUser(req,res)) return; const input=await body(req,22*1024*1024); const title=String(input.title||'').trim(), author=String(input.author||'').trim(), description=String(input.description||'').trim(), genre=String(input.genre||'Книга').trim(), year=Number(input.year||new Date().getFullYear()), color=String(input.color||'#421817');
        if(title.length<1||title.length>120||author.length<1||author.length>100||description.length<10||description.length>1200||genre.length<2||genre.length>60||!Number.isInteger(year)||year<1||year>new Date().getFullYear()||!/^#[0-9a-f]{6}$/i.test(color)) return json(res,400,{error:'Проверьте поля: название, автор, жанр, год и описание (от 10 символов)'});
        const status=input.status||'planned';
        if(!['planned','reading','finished'].includes(status))return json(res,400,{error:'Выберите статус книги'});
        const files=[];
        for(const [kind,max] of [['file',12],['cover',3]]){
          const item=input[kind];
          if(!item)continue;
          if(typeof item.base64!=='string')return json(res,400,{error:'Некорректный файл'});
          const bytes=Buffer.from(item.base64,'base64');
          const signature=bytes.subarray(0,8).toString('hex');
          const mime=kind==='cover'
            ? signature.startsWith('ffd8ff')?'image/jpeg':signature==='89504e470d0a1a0a'?'image/png':''
            : item.format==='epub'&&signature.startsWith('504b0304')?'application/epub+zip':item.format==='txt'?'text/plain; charset=utf-8':'';
          if(!mime||!bytes.length||bytes.length>max*1024*1024)return json(res,400,{error:'Обложка должна быть JPG или PNG до 3 МБ, книга — EPUB или TXT до 12 МБ'});
          files.push([kind,mime,bytes]);
        }
        db.exec('BEGIN');
        try {
          const result=db.prepare('INSERT INTO books(title,author,year,genre,description,color,owner_id,reading_status,progress) VALUES(?,?,?,?,?,?,?,?,?)').run(title,author,year,genre,description,color,user.id,status,status==='finished'?100:0);
          const id=Number(result.lastInsertRowid);
          for(const [kind,mime,bytes] of files)db.prepare('INSERT INTO book_files VALUES(?,?,?,?)').run(id,kind,mime,bytes);
          db.exec('COMMIT');
          return json(res,201,{book:bookRows(user.id).find(b=>b.id===id)});
        }catch(error){db.exec('ROLLBACK');throw error;}
      }
      const reading=route.match(/^\/api\/books\/(\d+)\/reading$/);
      if(reading&&req.method==='POST'){
        if(!requireUser(req,res))return;
        const id=Number(reading[1]);
        const book=db.prepare(`SELECT b.reading_status,b.progress FROM books b
          LEFT JOIN book_preferences p ON p.book_id=b.id AND p.user_id=?
          WHERE b.id=? AND COALESCE(p.hidden,0)=0`).get(user.id,id);
        if(!book)return json(res,404,{error:'Книга не найдена'});
        db.prepare(`INSERT INTO reading_list(user_id,book_id,status,progress,last_opened_at)
          VALUES(?,?,?,?,?) ON CONFLICT(user_id,book_id)
          DO UPDATE SET last_opened_at=MAX(COALESCE(reading_list.last_opened_at,0),excluded.last_opened_at)`)
          .run(user.id,id,book.reading_status,book.progress,Date.now());
        return json(res,200,{ok:true});
      }
      if(reading && req.method==='PATCH') {
        if(!requireUser(req,res)) return; const input=await body(req); const status=String(input.status||''); const progress=Number(input.progress);
        if(!['planned','reading','finished'].includes(status)||!Number.isInteger(progress)||progress<0||progress>100) return json(res,400,{error:'Укажите статус книги и прогресс от 0 до 100'});
        if(!db.prepare('SELECT id FROM books WHERE id=?').get(Number(reading[1]))) return json(res,404,{error:'Книга не найдена'});
        db.prepare('INSERT INTO reading_list(user_id,book_id,status,progress) VALUES(?,?,?,?) ON CONFLICT(user_id,book_id) DO UPDATE SET status=excluded.status,progress=excluded.progress').run(user.id,Number(reading[1]),status,progress);
        return json(res,200,{ok:true});
      }
      const one=route.match(/^\/api\/books\/(\d+)$/);
      if(one && req.method==='PATCH') {
        if(!requireUser(req,res))return;
        const id=Number(one[1]);
        const existing=bookRows(user.id).find(book=>book.id===id);
        if(!existing)return json(res,404,{error:'Книга не найдена'});
        if(!existing.canManage)return json(res,403,{error:'Эта книга принадлежит другому читателю'});
        const input=await body(req);
        const merged={title:String(input.title??existing.title).trim(),author:String(input.author??existing.author).trim(),year:Number(input.year??existing.year),genre:String(input.genre??existing.genre).trim(),description:String(input.description??existing.description).trim(),color:String(input.color??existing.color)};
        if(!merged.title||merged.title.length>120||!merged.author||merged.author.length>100||merged.description.length<10||merged.description.length>1200||!Number.isInteger(merged.year)||merged.year<1||merged.year>new Date().getFullYear()||!/^#[0-9a-f]{6}$/i.test(merged.color)||merged.genre.length<2||merged.genre.length>60)return json(res,400,{error:'Проверьте заполненные поля'});
        if(existing.isMine){
          db.prepare('UPDATE books SET title=?,author=?,year=?,genre=?,description=?,color=? WHERE id=?').run(merged.title,merged.author,merged.year,merged.genre,merged.description,merged.color,id);
        }else{
          db.prepare('INSERT INTO book_preferences(user_id,book_id,changes) VALUES(?,?,?) ON CONFLICT(user_id,book_id) DO UPDATE SET changes=excluded.changes').run(user.id,id,JSON.stringify(merged));
        }
        return json(res,200,{book:bookRows(user.id).find(book=>book.id===id)});
      }
      if(one && req.method==='DELETE') {
        if(!requireUser(req,res))return;
        const id=Number(one[1]);
        const book=db.prepare('SELECT owner_id FROM books WHERE id=?').get(id);
        if(!book)return json(res,404,{error:'Книга не найдена'});
        if(book.owner_id===user.id)db.prepare('DELETE FROM books WHERE id=?').run(id);
        else db.prepare('INSERT INTO book_preferences(user_id,book_id,hidden) VALUES(?,?,1) ON CONFLICT(user_id,book_id) DO UPDATE SET hidden=1').run(user.id,id);
        return json(res,200,{ok:true});
      }
      return json(res,404,{error:'Метод не найден'});
    }
    let file=route==='/' ? 'home.html' : route==='/library' ? 'index.html' : (route==='/login'||route==='/register') ? 'auth.html' : decodeURIComponent(route.slice(1));
    if(file.includes('..') || path.isAbsolute(file)) return json(res,403,{error:'Доступ запрещён'});
    const target=path.join(ROOT,'public',file); if(!target.startsWith(path.join(ROOT,'public')+path.sep) && target!==path.join(ROOT,'public','index.html')) return json(res,403,{error:'Доступ запрещён'});
    fs.readFile(target,(err,contents)=>{ if(err){res.writeHead(404,{'Content-Type':'text/plain; charset=utf-8'});res.end('Not found');return;} res.writeHead(200,{'Content-Type':MIME[path.extname(target)]||'application/octet-stream','X-Content-Type-Options':'nosniff'});res.end(contents); });
  } catch(error) {
    if(res.headersSent)return;
    if(error.message==='Неверный формат данных')return json(res,400,{error:error.message});
    if(error.message==='Слишком большой запрос')return json(res,413,{error:error.message});
    console.error(error);
    json(res,500,{error:'Что-то пошло не так'});
  }
});

setInterval(()=>db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()), 6*60*60*1000).unref();
if (demoMode) {
  seedDemoAccount();
  server.listen(PORT,'127.0.0.1',()=>console.log(`Демо «Переплёта»: http://127.0.0.1:${PORT}/login`));
} else {
  server.listen(PORT,()=>console.log(`Переплёт открыт: http://localhost:${PORT}`));
}
