// ===== CONFIGURAÇÃO E ESTADO =====
const SUPABASE_URL = window.APP_CONFIG?.SUPABASE_URL || '';
const SUPABASE_ANON_KEY = window.APP_CONFIG?.SUPABASE_ANON_KEY || '';
const supabaseClient = (SUPABASE_URL && SUPABASE_ANON_KEY && window.supabase)
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY)
    : null;
window.calendarSupabase = supabaseClient;

let currentDate = new Date();
let currentUser = null;
let selectedDay = null;
let editingEventId = null;
let selectedBgColor = '#a8c0e8';
let selectedTextColor = '#ffffff';
let selectedImageFile = null;
let events = {};
let eventsChannel = null;

function ensureBackendConfigured() {
    if (!supabaseClient) {
        alert('O calendário ainda não foi conectado ao Supabase. Configure supabase-config.js antes de publicar.');
        return false;
    }
    return true;
}

// ===== AUTENTICAÇÃO SEGURA (SUPABASE AUTH) =====
function showLogin() {
    document.getElementById('loginScreen').classList.add('active');
}

function closeLogin() {
    document.getElementById('loginScreen').classList.remove('active');
    document.getElementById('loginUser').value = '';
    document.getElementById('loginPass').value = '';
}

async function doLogin() {
    if (!ensureBackendConfigured()) return;
    const email = document.getElementById('loginUser').value.trim();
    const password = document.getElementById('loginPass').value;
    if (!email || !password) return alert('Informe seu e-mail e sua senha.');

    const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
    if (error) {
        alert('Não foi possível entrar. Confira seu e-mail e senha ou fale com o administrador.');
        console.error(error);
        return;
    }
    currentUser = data.user;
    closeLogin();
    updateUserUI();
    renderCalendar();
}

async function doLogout() {
    if (supabaseClient) await supabaseClient.auth.signOut();
    currentUser = null;
    updateUserUI();
    renderCalendar();
}

function updateUserUI() {
    const userInfo = document.getElementById('userInfo');
    const loginBtn = document.getElementById('loginBtn');
    const logoutBtn = document.getElementById('logoutBtn');
    if (currentUser) {
        const displayName = currentUser.user_metadata?.full_name || currentUser.email?.split('@')[0] || 'Staff';
        userInfo.style.display = 'flex';
        loginBtn.style.display = 'none';
        logoutBtn.style.display = 'block';
        document.getElementById('userAvatar').src = `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=a8c0e8&color=fff`;
        document.getElementById('userName').textContent = displayName;
    } else {
        userInfo.style.display = 'none';
        loginBtn.style.display = 'block';
        logoutBtn.style.display = 'none';
    }
}

// ===== EVENTOS COMPARTILHADOS =====
function eventIndexKey(ev) { return ev.isExtended ? ev.startDate : ev.singleDate; }

function rebuildEvents(rows) {
    events = {};
    (rows || []).forEach(row => {
        const ev = row.data;
        if (!ev) return;
        const key = eventIndexKey(ev);
        if (!events[key]) events[key] = [];
        events[key].push(ev);
    });
}

async function loadEvents() {
    if (!ensureBackendConfigured()) return;
    const { data, error } = await supabaseClient
        .from('calendar_events')
        .select('id, data')
        .order('start_date', { ascending: true });
    if (error) {
        console.error('Erro ao carregar calendar_events no Supabase:', error);
        const diagnostic = [
            error.message || 'Erro desconhecido',
            error.code ? `Código: ${error.code}` : '',
            error.details ? `Detalhes: ${error.details}` : '',
            error.hint ? `Sugestão: ${error.hint}` : ''
        ].filter(Boolean).join('\n');
        alert(`Não foi possível carregar os eventos.\n\n${diagnostic}\n\nConfira a URL/chave em supabase-config.js e se executou supabase-setup.sql.`);
        return;
    }
    rebuildEvents(data);
    renderCalendar();
}

function subscribeToEvents() {
    if (!supabaseClient || eventsChannel) return;
    eventsChannel = supabaseClient.channel('calendar-live-updates')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'calendar_events' }, payload => {
            if (payload.eventType === 'DELETE') {
                removeEventLocally(payload.old.id);
            } else if (payload.new?.data) {
                upsertEventLocally(payload.new.data);
            }
            renderCalendar();
            const dayModal = document.getElementById('dayModal');
            if (dayModal.classList.contains('active') && selectedDay) openDayModal(selectedDay);
        })
        .subscribe();
}

function upsertEventLocally(ev) {
    removeEventLocally(ev.id);
    const key = eventIndexKey(ev);
    if (!events[key]) events[key] = [];
    events[key].push(ev);
}

function removeEventLocally(id) {
    Object.keys(events).forEach(key => {
        events[key] = events[key].filter(ev => String(ev.id) !== String(id));
        if (!events[key].length) delete events[key];
    });
}

// ===== DATA E HORA =====
function updateDateTime() {
    const now = new Date();
    const options = { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' };
    document.getElementById('datetime').textContent = now.toLocaleDateString('pt-BR', options);
}

// ===== HELPERS DE DATA =====
function dateToStr(date) {
    return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}

function strToDate(str) {
    const [y, m, d] = str.split('-').map(Number);
    return new Date(y, m-1, d);
}

function daysBetween(startStr, endStr) {
    const s = strToDate(startStr);
    const e = strToDate(endStr);
    return Math.round((e - s) / (1000*60*60*24)) + 1;
}

function getEventsForDate(dateStr) {
    const result = [];
    if (events[dateStr]) {
        events[dateStr].forEach(ev => {
            if (!ev.isExtended) result.push(ev);
        });
    }
    Object.keys(events).forEach(key => {
        events[key].forEach(ev => {
            if (ev.isExtended && dateStr >= ev.startDate && dateStr <= ev.endDate) {
                if (!result.find(r => r.id === ev.id)) {
                    result.push(ev);
                }
            }
        });
    });
    return result;
}

// ===== RENDERIZAÇÃO DO CALENDÁRIO =====
function renderCalendar() {
    const year = currentDate.getFullYear();
    const month = currentDate.getMonth();

    const monthNames = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
    document.getElementById('monthYear').textContent = `${monthNames[month]} ${year}`;

    const firstDay = new Date(year, month, 1);
    const lastDay = new Date(year, month + 1, 0);
    const startDay = firstDay.getDay();
    const daysInMonth = lastDay.getDate();
    const prevMonthLastDay = new Date(year, month, 0).getDate();

    const gridBg = document.getElementById('calendarGridBg');
    const gridEvents = document.getElementById('calendarGridEvents');
    
    gridBg.innerHTML = '';
    gridEvents.innerHTML = '';

    let displayedDates = [];

    // Preenche dias do mês anterior
    for (let i = startDay - 1; i >= 0; i--) {
        const dayNum = prevMonthLastDay - i;
        displayedDates.push(dateToStr(new Date(year, month - 1, dayNum)));
    }
    // Dias do mês atual
    for (let d = 1; d <= daysInMonth; d++) {
        displayedDates.push(dateToStr(new Date(year, month, d)));
    }
    // Dias do próximo mês
    const totalCells = startDay + daysInMonth;
    const remainingCells = (7 - (totalCells % 7)) % 7;
    for (let i = 1; i <= remainingCells; i++) {
        displayedDates.push(dateToStr(new Date(year, month + 1, i)));
    }

    // Desenha os quadrados dos dias
    displayedDates.forEach((dateStr) => {
        const d = strToDate(dateStr);
        const dayCell = document.createElement('div');
        dayCell.className = 'day-cell';
        if (d.getMonth() !== month) dayCell.classList.add('other-month');
        if (dateStr === dateToStr(new Date())) dayCell.classList.add('today');
        
        dayCell.innerHTML = `<div class="day-number">${d.getDate()}</div>`;
        dayCell.onclick = () => {
            const dayEvents = getEventsForDate(dateStr);
            if (dayEvents.length > 0) openDayModal(dateStr);
            else if (currentUser) openEventModal(dateStr);
            else openDayModal(dateStr);
        };
        gridBg.appendChild(dayCell);
    });

    // ===== RENDERIZAR BARRAS DE EVENTOS =====
    let activeEvents = [];
    displayedDates.forEach(dateStr => {
        getEventsForDate(dateStr).forEach(ev => {
            if (!activeEvents.find(e => e.id === ev.id)) activeEvents.push(ev);
        });
    });

    // Ordena eventos (mais longos primeiro, depois por hora)
    activeEvents.sort((a, b) => {
        if (a.isExtended && !b.isExtended) return -1;
        if (!a.isExtended && b.isExtended) return 1;
        if (a.isExtended && b.isExtended) {
            const aDur = daysBetween(a.startDate, a.endDate);
            const bDur = daysBetween(b.startDate, b.endDate);
            if (aDur !== bDur) return bDur - aDur;
            return (a.startTime || '').localeCompare(b.startTime || '');
        }
        return (a.time || '').localeCompare(b.time || '');
    });

    let rowsOccupied = []; 

    activeEvents.forEach(ev => {
        let segments = [];
        if (ev.isExtended) {
            let currentSegment = null;
            let lastIndex = -1;
            displayedDates.forEach((dateStr, idx) => {
                if (dateStr >= ev.startDate && dateStr <= ev.endDate) {
                    if (currentSegment === null) {
                        currentSegment = { startIdx: idx, endIdx: idx };
                    } else {
                        const currDate = strToDate(dateStr);
                        // Quebra de semana (se for domingo, inicia novo segmento)
                        if (idx === lastIndex + 1 && currDate.getDay() !== 0) {
                            currentSegment.endIdx = idx;
                        } else {
                            segments.push(currentSegment);
                            currentSegment = { startIdx: idx, endIdx: idx };
                        }
                    }
                    lastIndex = idx;
                }
            });
            if (currentSegment) segments.push(currentSegment);
        } else {
            const idx = displayedDates.indexOf(ev.singleDate);
            if (idx !== -1) segments.push({ startIdx: idx, endIdx: idx });
        }

        segments.forEach(seg => {
            // Encontra linha vertical livre
            let assignedRow = 0;
            while (true) {
                if (!rowsOccupied[assignedRow]) rowsOccupied[assignedRow] = [];
                let hasCollision = false;
                for (let col = seg.startIdx; col <= seg.endIdx; col++) {
                    if (rowsOccupied[assignedRow][col]) { hasCollision = true; break; }
                }
                if (!hasCollision) break;
                assignedRow++;
            }

            if (!rowsOccupied[assignedRow]) rowsOccupied[assignedRow] = [];
            for (let col = seg.startIdx; col <= seg.endIdx; col++) {
                rowsOccupied[assignedRow][col] = true;
            }

            const barEl = document.createElement('div');
            barEl.className = 'event-bar';
            
            barEl.style.backgroundColor = ev.bgColor || '#a8c0e8';
            barEl.style.color = ev.textColor || '#ffffff';
            
            // Cálculo do CSS Grid para a largura
            const gridStartCol = (seg.startIdx % 7) + 1;
            const gridEndCol = (seg.endIdx % 7) + 2; 
            barEl.style.gridColumn = `${gridStartCol} / ${gridEndCol}`;
            
            // Cálculo da altura (linha da grade)
            const startRow = Math.floor(seg.startIdx / 7) + 1; 
            barEl.style.gridRow = startRow;
            
            barEl.style.marginTop = `${assignedRow * 24 + 30}px`; 

            if (ev.isExtended) {
                const isRealStart = displayedDates[seg.startIdx] === ev.startDate || strToDate(displayedDates[seg.startIdx]).getDay() === 0;
                const isRealEnd = displayedDates[seg.endIdx] === ev.endDate || strToDate(displayedDates[seg.endIdx]).getDay() === 6;

                if (isRealStart && isRealEnd) barEl.classList.add('single');
                else if (isRealStart) barEl.classList.add('start');
                else if (isRealEnd) barEl.classList.add('end');
                else barEl.classList.add('middle');

                let prefix = displayedDates[seg.startIdx] === ev.startDate ? '▶ ' : '◀ ';
                barEl.innerHTML = `<span style="opacity:0.8; margin-right:4px;">${prefix}</span> ${ev.title}`;
            } else {
                barEl.classList.add('single');
                barEl.innerHTML = `<span style="opacity:0.8; margin-right:4px;">${ev.time || ''}</span> ${ev.title}`;
            }

            barEl.title = ev.title + (ev.location ? ' @ ' + ev.location : '');
            barEl.onclick = (e) => {
                e.stopPropagation();
                if (currentUser) openEventModal(ev.isExtended ? ev.startDate : ev.singleDate, ev.id);
                else openDayModal(ev.isExtended ? ev.startDate : ev.singleDate);
            };

            gridEvents.appendChild(barEl);
        });
    });
}

function changeMonth(dir) {
    currentDate.setMonth(currentDate.getMonth() + dir);
    renderCalendar();
}

function goToToday() {
    currentDate = new Date();
    renderCalendar();
}

// ===== SELEÇÃO DE CORES =====
function selectBgColor(el) {
    document.querySelectorAll('#bgColorOptions .color-option').forEach(c => c.classList.remove('selected'));
    el.classList.add('selected');
    selectedBgColor = el.dataset.color;
}

function selectTextColor(el) {
    document.querySelectorAll('#textColorOptions .color-option').forEach(c => c.classList.remove('selected'));
    el.classList.add('selected');
    selectedTextColor = el.dataset.color;
}

// ===== TOGGLE E OUTROS =====
function toggleExtended() {
    const isExtended = document.getElementById('isExtended').checked;
    document.getElementById('singleDateFields').style.display = isExtended ? 'none' : 'grid';
    document.getElementById('multiDateFields').classList.toggle('active', isExtended);
    
    if (isExtended && !document.getElementById('eventStartDate').value && selectedDay) {
        document.getElementById('eventStartDate').value = selectedDay;
        document.getElementById('eventEndDate').value = selectedDay;
    }
    updateRangeInfo();
}

function updateRangeInfo() {
    const startDate = document.getElementById('eventStartDate').value;
    const endDate = document.getElementById('eventEndDate').value;
    const info = document.getElementById('dateRangeInfo');

    if (startDate && endDate && endDate >= startDate) {
        const total = daysBetween(startDate, endDate);
        const [sy, sm, sd] = startDate.split('-');
        const [ey, em, ed] = endDate.split('-');
        info.textContent = `📆 ${total} dia(s) — de ${sd}/${sm}/${sy} até ${ed}/${em}/${ey}`;
        info.classList.add('active');
    } else if (startDate && endDate && endDate < startDate) {
        info.textContent = '⚠️ A data final deve ser depois da inicial!';
        info.classList.add('active');
        info.style.background = '#fce7f3';
        info.style.color = '#c76b8a';
    } else {
        info.classList.remove('active');
        info.style.background = '#e0f2fe';
        info.style.color = '#5a6b8a';
    }
}

// ===== MODAL DE EVENTO =====
function openEventModal(dateStr, eventId = null) {
    if (!currentUser) {
        alert('🔒 Você precisa estar logado como staff para adicionar ou editar eventos!');
        return;
    }

    selectedDay = dateStr;
    editingEventId = eventId;
    document.getElementById('modalTitle').textContent = eventId ? 'Editar Evento' : 'Adicionar Evento';
    document.getElementById('deleteBtn').style.display = eventId ? 'block' : 'none';

    // Reseta o formulário
    document.getElementById('eventTitle').value = '';
    document.getElementById('eventTime').value = '';
    document.getElementById('eventDate').value = dateStr;
    document.getElementById('eventLocation').value = '';
    document.getElementById('eventDescription').value = '';
    document.getElementById('eventImage').value = '';
    selectedImageFile = null;
    document.getElementById('imagePreview').style.display = 'none';
    document.getElementById('imagePreview').src = '';
    document.getElementById('isExtended').checked = false;
    document.getElementById('eventStartDate').value = '';
    document.getElementById('eventEndDate').value = '';
    document.getElementById('eventStartTime').value = '';
    document.getElementById('eventEndTime').value = '';
    document.getElementById('dateRangeInfo').classList.remove('active');

    selectedBgColor = '#a8c0e8';
    selectedTextColor = '#ffffff';
    
    document.querySelectorAll('#bgColorOptions .color-option').forEach(c => {
        c.classList.toggle('selected', c.dataset.color === '#a8c0e8');
    });
    document.querySelectorAll('#textColorOptions .color-option').forEach(c => {
        c.classList.toggle('selected', c.dataset.color === '#ffffff');
    });

    // Se estiver editando, preenche os dados
    if (eventId) {
        let ev = null;
        if (events[dateStr]) ev = events[dateStr].find(e => e.id === eventId);
        if (!ev) {
            Object.keys(events).forEach(k => {
                const found = events[k].find(e => e.id === eventId);
                if (found) ev = found;
            });
        }
        
        if (ev) {
            document.getElementById('eventTitle').value = ev.title;
            document.getElementById('eventLocation').value = ev.location;
            document.getElementById('eventDescription').value = ev.description || '';
            
            if (ev.image) {
                document.getElementById('imagePreview').src = ev.image;
                document.getElementById('imagePreview').style.display = 'block';
            }
            
            if (ev.isExtended) {
                document.getElementById('isExtended').checked = true;
                document.getElementById('eventStartDate').value = ev.startDate;
                document.getElementById('eventEndDate').value = ev.endDate;
                document.getElementById('eventStartTime').value = ev.startTime || '';
                document.getElementById('eventEndTime').value = ev.endTime || '';
                toggleExtended();
            } else {
                document.getElementById('eventDate').value = ev.singleDate || dateStr;
                document.getElementById('eventTime').value = ev.time || '';
            }
            
            selectedBgColor = ev.bgColor || '#a8c0e8';
            selectedTextColor = ev.textColor || '#ffffff';
            
            document.querySelectorAll('#bgColorOptions .color-option').forEach(c => {
                c.classList.toggle('selected', c.dataset.color === selectedBgColor);
            });
            document.querySelectorAll('#textColorOptions .color-option').forEach(c => {
                c.classList.toggle('selected', c.dataset.color === selectedTextColor);
            });
        }
    }

    document.getElementById('eventModal').classList.add('active');
}

function openEventModalFromDay() {
    closeDayModal();
    openEventModal(selectedDay);
}

function closeModal() {
    document.getElementById('eventModal').classList.remove('active');
    editingEventId = null;
}

function previewImage(e) {
    const file = e.target.files[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return alert('Selecione um arquivo de imagem.');
    if (file.size > 5 * 1024 * 1024) {
        e.target.value = '';
        return alert('A imagem deve ter no máximo 5 MB.');
    }
    selectedImageFile = file;
    const previewUrl = URL.createObjectURL(file);
    document.getElementById('imagePreview').src = previewUrl;
    document.getElementById('imagePreview').style.display = 'block';
}

async function uploadEventImage(eventId, file) {
    if (!file) return null;
    const extension = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    const path = `${eventId}/${Date.now()}.${extension}`;
    const { error } = await supabaseClient.storage.from('event-images').upload(path, file, {
        cacheControl: '3600', upsert: false, contentType: file.type
    });
    if (error) throw error;
    const { data } = supabaseClient.storage.from('event-images').getPublicUrl(path);
    return data.publicUrl;
}

async function saveEvent() {
    if (!currentUser) return alert('Entre com uma conta Staff para salvar eventos.');
    if (!ensureBackendConfigured()) return;

    const isExtended = document.getElementById('isExtended').checked;
    const title = document.getElementById('eventTitle').value.trim();
    const location = document.getElementById('eventLocation').value.trim();
    const description = document.getElementById('eventDescription').value.trim();
    const previous = editingEventId ? findEventById(editingEventId) : null;
    let eventData;

    if (!title || !location) return alert('Preencha os campos obrigatórios: Nome e Local!');
    if (isExtended) {
        const startDate = document.getElementById('eventStartDate').value;
        const endDate = document.getElementById('eventEndDate').value;
        if (!startDate || !endDate) return alert('Preencha as datas inicial e final!');
        if (endDate < startDate) return alert('A data final deve ser depois da data inicial!');
        eventData = {
            id: editingEventId || crypto.randomUUID(), title, location, description,
            image: previous?.image || null, bgColor: selectedBgColor, textColor: selectedTextColor,
            isExtended: true, startDate, endDate,
            startTime: document.getElementById('eventStartTime').value || null,
            endTime: document.getElementById('eventEndTime').value || null,
            createdBy: currentUser.user_metadata?.full_name || currentUser.email
        };
    } else {
        const date = document.getElementById('eventDate').value;
        const time = document.getElementById('eventTime').value;
        if (!date || !time) return alert('Preencha a data e o horário!');
        eventData = {
            id: editingEventId || crypto.randomUUID(), title, location, description,
            image: previous?.image || null, bgColor: selectedBgColor, textColor: selectedTextColor,
            isExtended: false, singleDate: date, time,
            createdBy: currentUser.user_metadata?.full_name || currentUser.email
        };
    }

    const saveButton = document.querySelector('#eventModal .btn-success');
    saveButton.disabled = true;
    saveButton.textContent = 'Salvando...';
    try {
        if (selectedImageFile) eventData.image = await uploadEventImage(eventData.id, selectedImageFile);
        const startDate = isExtended ? eventData.startDate : eventData.singleDate;
        const { error } = await supabaseClient.from('calendar_events').upsert({
            id: String(eventData.id), start_date: startDate, data: eventData,
            created_by: currentUser.id,
            created_by_name: currentUser.user_metadata?.full_name || currentUser.email
        });
        if (error) throw error;
        upsertEventLocally(eventData);
        closeModal();
        renderCalendar();
    } catch (error) {
        console.error(error);
        alert(`Não foi possível salvar o evento: ${error.message || 'erro desconhecido'}`);
    } finally {
        saveButton.disabled = false;
        saveButton.textContent = 'Salvar';
        selectedImageFile = null;
    }
}

function findEventById(id) {
    for (const key of Object.keys(events)) {
        const found = events[key].find(ev => String(ev.id) === String(id));
        if (found) return found;
    }
    return null;
}

async function deleteEvent() {
    if (!currentUser) return alert('Entre com uma conta Staff para excluir eventos.');
    if (!confirm('Tem certeza que deseja excluir este evento?')) return;
    const { error } = await supabaseClient.from('calendar_events').delete().eq('id', String(editingEventId));
    if (error) {
        console.error(error);
        return alert(`Não foi possível excluir o evento: ${error.message}`);
    }
    removeEventLocally(editingEventId);
    closeModal();
    renderCalendar();
}

// ===== MODAL DE DIA =====
function openDayModal(dateStr) {
    selectedDay = dateStr;
    const dayEvents = getEventsForDate(dateStr);
    const [y, m, d] = dateStr.split('-');
    document.getElementById('dayModalTitle').textContent = `📅 ${d}/${m}/${y}`;

    const list = document.getElementById('dayEventsList');
    list.innerHTML = '';

    if (dayEvents.length === 0) {
        list.innerHTML = '<p class="no-events">Nenhum evento neste dia.</p>';
    } else {
        dayEvents.sort((a, b) => {
            const ta = a.isExtended ? (a.startTime || '00:00') : (a.time || '00:00');
            const tb = b.isExtended ? (b.startTime || '00:00') : (b.time || '00:00');
            return ta.localeCompare(tb);
        }).forEach(ev => {
            const item = document.createElement('div');
            item.className = 'event-item';
            item.style.borderLeftColor = ev.bgColor || '#a8c0e8';
            
            let dateInfo = '';
            let rangeBadge = '';
            
            if (ev.isExtended) {
                const [sy, sm, sd] = ev.startDate.split('-');
                const [ey, em, ed] = ev.endDate.split('-');
                const total = daysBetween(ev.startDate, ev.endDate);
                dateInfo = `🕐 ${ev.startTime || '--:--'}${ev.endTime ? ' - ' + ev.endTime : ''} &nbsp;|&nbsp; 📍 ${ev.location}`;
                rangeBadge = `<span class="event-range-badge">📆 ${total}d: ${sd}/${sm} → ${ed}/${em}</span>`;
            } else {
                dateInfo = `🕐 ${ev.time} &nbsp;|&nbsp; 📍 ${ev.location}`;
            }

            item.innerHTML = `
                ${ev.image ? `<img src="${ev.image}" alt="${ev.title}">` : `<div style="width:60px;height:60px;background:${ev.bgColor || '#a8c0e8'};color:${ev.textColor || '#fff'};border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:1.5rem;flex-shrink:0;">📌</div>`}
                <div class="event-item-info">
                    <h4>${ev.title} ${rangeBadge}</h4>
                    <p>${dateInfo}</p>
                    ${ev.description ? `<p>📝 ${ev.description}</p>` : ''}
                    <p style="font-size:0.75rem;color:#94a3b8;">Criado por: ${ev.createdBy || 'Staff'}</p>
                </div>
            `;
            if (currentUser) {
                item.style.cursor = 'pointer';
                item.onclick = () => {
                    closeDayModal();
                    openEventModal(dateStr, ev.id);
                };
            }
            list.appendChild(item);
        });
    }

    document.getElementById('addEventFromDay').style.display = currentUser ? 'block' : 'none';
    document.getElementById('dayModal').classList.add('active');
}

function closeDayModal() {
    document.getElementById('dayModal').classList.remove('active');
}

// ===== INICIALIZAÇÃO =====
async function init() {
    updateUserUI();
    updateDateTime();
    setInterval(updateDateTime, 1000);
    renderCalendar();

    document.getElementById('eventModal').addEventListener('click', e => {
        if (e.target.id === 'eventModal') closeModal();
    });
    document.getElementById('dayModal').addEventListener('click', e => {
        if (e.target.id === 'dayModal') closeDayModal();
    });
    document.getElementById('loginScreen').addEventListener('click', e => {
        if (e.target.id === 'loginScreen') closeLogin();
    });
    document.getElementById('loginPass').addEventListener('keypress', e => {
        if (e.key === 'Enter') doLogin();
    });
    window.addEventListener('resize', renderCalendar);

    if (!ensureBackendConfigured()) return;
    const { data: { session } } = await supabaseClient.auth.getSession();
    currentUser = session?.user || null;
    updateUserUI();
    await loadEvents();
    subscribeToEvents();

    supabaseClient.auth.onAuthStateChange((_event, sessionNow) => {
        currentUser = sessionNow?.user || null;
        updateUserUI();
        renderCalendar();
    });
}

// Funções chamadas pelos atributos onclick do HTML.
Object.assign(window, {
    showLogin, closeLogin, doLogin, doLogout, changeMonth, goToToday,
    selectBgColor, selectTextColor, toggleExtended, updateRangeInfo,
    openEventModal, openEventModalFromDay, closeModal, previewImage,
    saveEvent, deleteEvent, openDayModal, closeDayModal
});

init();
