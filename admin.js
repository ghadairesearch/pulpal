document.addEventListener('DOMContentLoaded', () => {
    const TOKEN_KEY = 'pulpal_admin_token_v1';
    const loginScreen = document.getElementById('admin-login-screen');
    const loginForm = document.getElementById('admin-login-form');
    const loginError = document.getElementById('admin-login-error');
    const codeInput = document.getElementById('admin-code');
    const panel = document.getElementById('admin-panel');
    const bar = document.getElementById('admin-bar');
    const rows = document.getElementById('reviewer-rows');
    const missingEl = document.getElementById('missing-images');
    let token = null;

    function storageGet(k) { try { return sessionStorage.getItem(k); } catch (e) { return null; } }
    function storageSet(k, v) { try { sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } }
    function storageRemove(k) { try { sessionStorage.removeItem(k); } catch (e) { /* ignore */ } }

    function showLogin(message) {
        token = null;
        storageRemove(TOKEN_KEY);
        panel.classList.add('hidden');
        bar.classList.add('hidden');
        loginScreen.classList.remove('hidden');
        codeInput.value = '';
        loginError.textContent = message || '';
        loginError.classList.toggle('hidden', !message);
    }

    function cell(text) {
        const td = document.createElement('td');
        td.textContent = text;
        return td;
    }

    async function loadStatus(t) {
        const res = await fetch('/api/admin/status', { headers: { Authorization: `Bearer ${t}` } });
        if (!res.ok) { showLogin(res.status === 403 || res.status === 401 ? '' : 'Could not load status'); return; }
        token = t;
        storageSet(TOKEN_KEY, t);
        const data = await res.json();
        rows.innerHTML = '';
        data.reviewers.forEach(r => {
            const tr = document.createElement('tr');
            const label = r.display_name === `Reviewer ${r.username}` ? r.username : `${r.username} (${r.display_name})`;
            tr.appendChild(cell(r.copy_of ? `${label} — copy of ${r.copy_of}` : label));
            tr.appendChild(cell(r.pairs.map(p => `pair ${p}`).join(' + ')));
            tr.appendChild(cell(`${r.submitted} / ${r.assigned}`));
            tr.appendChild(cell(r.code_set ? 'Set' : 'Not set: this reviewer cannot sign in'));
            rows.appendChild(tr);
        });
        if (data.radiographs_missing.length) {
            missingEl.textContent = `${data.radiographs_missing.length} of ${data.radiographs_needed.length} radiographs are not in the radiographs folder, so those questions show no image: ${data.radiographs_missing.join(', ')}`;
            missingEl.classList.remove('hidden');
        } else {
            missingEl.classList.add('hidden');
        }
        loginScreen.classList.add('hidden');
        panel.classList.remove('hidden');
        bar.classList.remove('hidden');
    }

    async function download(url, filename) {
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) { showLogin('Please sign in again'); return; }
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(a.href);
    }

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
            const res = await fetch('/api/admin/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code: codeInput.value })
            });
            const data = await res.json();
            if (!res.ok) { showLogin(data.detail || 'Sign-in failed'); return; }
            await loadStatus(data.token);
        } catch (err) {
            showLogin('Could not reach the server');
        }
    });

    const today = () => new Date().toISOString().slice(0, 10);
    document.getElementById('download-csv').addEventListener('click', () => download('/api/admin/reviews.csv', `pulpal_reviews_${today()}.csv`));
    document.getElementById('download-json').addEventListener('click', () => download('/api/admin/reviews', `pulpal_reviews_${today()}.json`));
    document.getElementById('admin-logout').addEventListener('click', () => showLogin());

    const saved = storageGet(TOKEN_KEY);
    if (saved) { loadStatus(saved); } else { showLogin(); }
});
