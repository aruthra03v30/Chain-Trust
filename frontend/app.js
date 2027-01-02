// CHAIN TRUST - MAIN APPLICATION
// ==========================================

const API = 'https://chaintrust-backend-xlt1.onrender.com';
const SEPOLIA_CHAIN_ID = '0xaa36a7';
const PRECONFIGURED_ARBITER_ADDRESS =
    '0x4e7f116Afe02FcDdB044086bF19E3F0997c89704';

let token = localStorage.getItem('chaintrust_token') || '';
const walletRoles = {
    client: {
        buttonId: 'connect-client-wallet',
        addressId: 'client-wallet-address',
        messageId: 'client-wallet-message',
        connectLabel: 'Connect Client Wallet',
        pendingLabel: 'Checking Client Wallet...',
        authorizedLabel: 'Client Wallet Authorized (Inactive)',
        connectedLabel: 'Client Wallet Connected'
    },
    freelancer: {
        buttonId: 'connect-freelancer-wallet',
        addressId: 'freelancer-wallet-address',
        messageId: 'freelancer-wallet-message',
        connectLabel: 'Connect Freelancer Wallet',
        pendingLabel: 'Checking Freelancer Wallet...',
        authorizedLabel: 'Freelancer Wallet Authorized (Inactive)',
        connectedLabel: 'Freelancer Wallet Connected'
    }
};
const walletConnections = {
    client: {
        address: '',
        authorized: false,
        active: false,
        provider: null,
        listenerProvider: null,
        revision: 0
    },
    freelancer: {
        address: '',
        authorized: false,
        active: false,
        provider: null,
        listenerProvider: null,
        revision: 0
    }
};
let walletButtonElement = null;
let clientFundingButtonElement = null;
let clientReleaseButtonElement = null;
let freelancerDisputeButtonElement = null;
let currentUser = null;
let mySubmissions = [];
let loadedProjects = [];
let arbiterWalletProvider = null;
let arbiterWalletAddress = '';
let arbiterListenerProvider = null;
let arbiterDisputes = [];
let arbiterActionInProgress = false;
let arbiterConnectionPending = false;
let ethersLoadPromise = null;

const el = (id) => document.getElementById(id);

// ==========================================
// MESSAGES
// ==========================================

function msg(message) {
    const notice =
        el('notice') ||
        el('project-message') ||
        el('transaction-message');

    if (notice) notice.textContent = message;

    console.log('ChainTrust:', message);
}

// ==========================================
// HELPERS
// ==========================================

function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[char]));
}

function formatInr(amount) {
    return new Intl.NumberFormat('en-IN', {
        style: 'currency',
        currency: 'INR',
        maximumFractionDigits: 2
    }).format(amount);
}

function formatEscrowAmount(amountWei) {
    if (typeof amountWei !== 'string' || !/^\d+$/.test(amountWei)) {
        return 'Not recorded';
    }
    const wei = BigInt(amountWei);
    const wholeEth = wei / 10n ** 18n;
    const fraction = (wei % 10n ** 18n)
        .toString()
        .padStart(18, '0')
        .replace(/0+$/, '');
    return fraction ? `${wholeEth}.${fraction}` : String(wholeEth);
}

function hasEthersV6() {
    return Boolean(
        window.ethers &&
        typeof window.ethers.BrowserProvider === 'function' &&
        typeof window.ethers.Contract === 'function' &&
        typeof window.ethers.getAddress === 'function'
    );
}

function ensureEthersLoaded() {
    if (hasEthersV6()) return Promise.resolve();
    if (ethersLoadPromise) return ethersLoadPromise;

    ethersLoadPromise = new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src =
            'https://unpkg.com/ethers@6.13.5/dist/ethers.umd.min.js';
        script.async = true;
        const timeout = window.setTimeout(() => {
            script.remove();
            reject(new Error('Ethers.js fallback CDN timed out.'));
        }, 15000);

        script.onload = () => {
            window.clearTimeout(timeout);
            if (hasEthersV6()) {
                resolve();
            } else {
                reject(new Error('Ethers.js loaded without exposing the v6 API.'));
            }
        };
        script.onerror = () => {
            window.clearTimeout(timeout);
            reject(new Error('Ethers.js fallback CDN could not be loaded.'));
        };
        document.head.appendChild(script);
    }).catch(error => {
        ethersLoadPromise = null;
        console.error('Unable to load Ethers.js from the fallback CDN:', error);
        throw new Error(
            'Ethers.js could not load from the available CDNs. Check network access and refresh the page.'
        );
    });

    return ethersLoadPromise;
}

function isValidEthAmount(value) {
    const amount = String(value ?? '').trim();
    const match = amount.match(/^(?:\d+(?:\.\d{0,18})?|\.\d{1,18})$/);
    return Boolean(match && /[1-9]/.test(amount));
}

function getFormData(form) {
    return Object.fromEntries(new FormData(form).entries());
}

function getHeaders() {
    return {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {})
    };
}

function saveSession(result) {
    token = result.access_token;
    currentUser = result.user;

    localStorage.setItem('chaintrust_token', token);
    localStorage.setItem('chaintrust_user', JSON.stringify(currentUser));
}

function redirectByRole(role) {
    if (role === 'client') {
        window.location.replace('client-dashboard.html');
    } else if (role === 'freelancer') {
        window.location.replace('freelancer-dashboard.html');
    } else {
        msg('Your account role is invalid.');
    }
}

// ==========================================
// FREELANCER APPLIED PROJECTS
// ==========================================

function getAppliedProjects() {
    if (!currentUser) return [];

    try {
        return JSON.parse(
            localStorage.getItem('chaintrust_applied_' + currentUser.id) || '[]'
        );
    } catch {
        return [];
    }
}

function markProjectApplied(projectId) {
    if (!currentUser) return;

    const applied = getAppliedProjects();

    if (!applied.includes(Number(projectId))) {
        applied.push(Number(projectId));
    }

    localStorage.setItem(
        'chaintrust_applied_' + currentUser.id,
        JSON.stringify(applied)
    );
}

// ==========================================
// API CONNECTION
// ==========================================

async function api(path, options = {}) {
    const headers = {
        ...getHeaders(),
        ...(options.headers || {})
    };

    if (options.body instanceof FormData) {
        delete headers['Content-Type'];
    }

    const response = await fetch(API + path, {
        ...options,
        headers
    });

    let result = {};

    try {
        result = await response.json();
    } catch {
        result = {};
    }

    if (!response.ok) {
        throw new Error(result.detail || 'API request failed');
    }

    return result;
}

// ==========================================
// SESSION DISPLAY
// ==========================================

function updateSession() {
    const sessionElement = el('session');

    if (sessionElement) {
        sessionElement.textContent = token ? '● Signed in' : '○ Guest';
    }
}

// ==========================================
// REGISTRATION
// ==========================================

function setupRegister() {
    const form = el('register');
    if (!form) return;

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        const submitButton = form.querySelector('button[type="submit"]');

        try {
            if (submitButton) submitButton.disabled = true;

            msg('Creating your account...');

            const result = await api('/api/auth/register', {
                method: 'POST',
                body: JSON.stringify(getFormData(form))
            });

            if (!result.access_token || !result.user) {
                throw new Error('Invalid registration response.');
            }

            saveSession(result);
            msg('Account created successfully! Redirecting...');

            setTimeout(() => redirectByRole(result.user.role), 800);

        } catch (error) {
            msg(error.message);
            if (submitButton) submitButton.disabled = false;
        }
    });
}

// ==========================================
// LOGIN
// ==========================================

function setupLogin() {
    const form = el('login');
    if (!form) return;

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        const submitButton = form.querySelector('button[type="submit"]');

        try {
            if (submitButton) submitButton.disabled = true;

            msg('Signing in...');

            const formData = getFormData(form);

            const response = await fetch(API + '/api/auth/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: new URLSearchParams({
                    username: formData.email,
                    password: formData.password
                })
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.detail || 'Login failed');
            }

            if (!result.access_token || !result.user) {
                throw new Error('Invalid login response.');
            }

            saveSession(result);
            msg('Login successful! Redirecting...');

            setTimeout(() => redirectByRole(result.user.role), 800);

        } catch (error) {
            msg(error.message);
            if (submitButton) submitButton.disabled = false;
        }
    });
}

// ==========================================
// PROTECT DASHBOARDS
// ==========================================

async function checkDashboardAccess() {
    const page = document.body.dataset.page;

    if (page !== 'client' && page !== 'freelancer') {
        return true;
    }

    if (!token) {
        window.location.replace('index.html');
        return false;
    }

    try {
        const user = await api('/api/auth/me');

        currentUser = user;

        localStorage.setItem('chaintrust_user', JSON.stringify(user));

        if (user.role !== page) {
            redirectByRole(user.role);
            return false;
        }

        const welcome = document.querySelector('.dashboard-welcome h1');

        if (welcome) {
            welcome.textContent = 'Welcome, ' + user.name + '!';
        }

        return true;

    } catch (error) {
        console.error('Session verification failed:', error);

        token = '';
        currentUser = null;

        localStorage.removeItem('chaintrust_token');
        localStorage.removeItem('chaintrust_user');

        window.location.replace('index.html');
        return false;
    }
}

// ==========================================
// LOGOUT
// ==========================================

function setupLogout() {
    const button = el('logout');
    if (!button) return;

    button.addEventListener('click', () => {
        token = '';
        currentUser = null;

        localStorage.removeItem('chaintrust_token');
        localStorage.removeItem('chaintrust_user');

        window.location.replace('index.html');
    });
}

// ==========================================
// MOBILE NAVIGATION
// ==========================================

function setupMobileMenu() {
    const toggle = el('menu-toggle');
    const navigation = el('dashboard-nav');

    if (!toggle || !navigation) return;

    toggle.addEventListener('click', () => {
        navigation.classList.toggle('active');
    });

    navigation.querySelectorAll('a').forEach((link) => {
        link.addEventListener('click', () => {
            navigation.classList.remove('active');
        });
    });
}

// ==========================================
// PUBLISH PROJECT
// ==========================================

function setupProjectForm() {
    const form = el('project-form');
    if (!form) return;

    form.addEventListener('submit', async (event) => {
        event.preventDefault();

        const submitButton = form.querySelector('button[type="submit"]');

        try {
            if (submitButton) submitButton.disabled = true;

            const project = getFormData(form);
            project.budget = Number(project.budget);

            await api('/api/projects', {
                method: 'POST',
                body: JSON.stringify(project)
            });

            form.reset();

            msg('Project published successfully!');

            await loadProjects();

        } catch (error) {
            msg(error.message);

        } finally {
            if (submitButton) submitButton.disabled = false;
        }
    });
}

// ==========================================
// FREELANCER - MY WORK
// ==========================================

function submissionStatusLabel(status) {
    return ({
        submitted: 'Submitted',
        approved: 'Approved',
        revision_requested: 'Revision Requested'
    })[status] || 'Not Submitted';
}

function renderSubmissionFiles(files) {
    if (!files || files.length === 0) return '';

    return `
        <ul class="submission-files">
            ${files.map(file => `
                <li>
                    <button
                        type="button"
                        class="download-submission-file"
                        data-file-id="${Number(file.id)}"
                        data-file-name="${esc(file.original_name)}"
                    >Download ${esc(file.original_name)}</button>
                </li>
            `).join('')}
        </ul>
    `;
}

function renderMyWork(submissions) {
    const container = el('my-applications');

    if (!container || currentUser?.role !== 'freelancer') return;

    const disputeSelect = el('dispute-project-select');
    const escrowProjects = submissions.filter(project => project.escrow_address);
    const escrowStatus = el('escrow-status');
    const escrowContainer = el('freelancer-escrows');
    if (escrowStatus) {
        escrowStatus.textContent = escrowProjects.length
            ? `${escrowProjects.length} registered escrow${escrowProjects.length === 1 ? '' : 's'}.`
            : 'No active escrow displayed.';
    }
    if (escrowContainer) {
        escrowContainer.innerHTML = escrowProjects.map(project => `
            <article class="project-card">
                <h3>${esc(project.title || 'Untitled project')}</h3>
                <p><strong>Escrow amount:</strong>
                    ${esc(formatEscrowAmount(project.escrow_amount_wei))} ETH
                </p>
                <p><strong>Contract address:</strong><br>
                    <code>${esc(project.escrow_address)}</code>
                </p>
                <p><strong>Status:</strong>
                    ${esc(project.escrow_status_code === undefined
                        ? project.escrow_status_sync_error
                            ? `${project.escrow_status || 'Unknown'} (live status unavailable)`
                            : project.escrow_status || 'Unknown'
                        : `${project.escrow_status} (${project.escrow_status_code})`)}
                </p>
            </article>
        `).join('');
    }
    if (disputeSelect) {
        disputeSelect.innerHTML = `
            <option value="">Select a funded project escrow</option>
            ${escrowProjects.map(project => `
                <option value="${Number(project.project_id)}">
                    ${esc(project.title)}
                </option>
            `).join('')}
        `;
    }

    const myProjects = submissions.filter(project =>
        String(project.project_status).toLowerCase() === 'in_progress'
    );

    const approvedCount = myProjects.filter(
        project => project.status === 'approved'
    ).length;
    const completedCount = el('completed-project-count');
    if (completedCount) completedCount.textContent = approvedCount;

    if (myProjects.length === 0) {
        container.innerHTML = `
            <p>Your accepted projects will appear here.</p>
        `;
        return;
    }

    container.innerHTML = myProjects.map(project => {
        const status = project.status || 'not_submitted';
        const canSubmit = status === 'not_submitted' ||
            status === 'revision_requested';

        return `
            <article class="project-card">

                <span class="tag">
                    ${esc(submissionStatusLabel(status).toUpperCase())}
                </span>

                <h3>${esc(project.title)}</h3>

                <p>
                    <strong>Submission status:</strong>
                    ${esc(submissionStatusLabel(status))}
                </p>

                ${project.message ? `
                    <p><strong>Submission message:</strong></p>
                    <p>${esc(project.message)}</p>
                ` : ''}

                ${project.review_message ? `
                    <p><strong>Client review:</strong></p>
                    <p>${esc(project.review_message)}</p>
                ` : ''}

                ${renderSubmissionFiles(project.files)}

                ${canSubmit ? `
                    <form
                        class="work-submission-form"
                        data-project-id="${Number(project.project_id)}"
                    >
                        <h4>${status === 'revision_requested'
                            ? 'Submit Revised Work'
                            : 'Submit Completed Work'}</h4>
                        <label>Submission message</label>
                        <textarea
                            name="message"
                            minlength="5"
                            maxlength="5000"
                            placeholder="Summarize the completed work..."
                            required
                        ></textarea>
                        <label>Project files (PDF, ZIP, DOCX, or source code; max 25 MB each)</label>
                        <input
                            type="file"
                            name="files"
                            accept=".pdf,.zip,.docx,.py,.js,.ts,.jsx,.tsx,.html,.css,.scss,.json,.xml,.yaml,.yml,.md,.txt,.java,.c,.h,.cpp,.hpp,.cs,.go,.rs,.php,.rb,.swift,.kt,.sql,.sh,.ps1,.bat,.sol,.vue,.svelte,.ipynb"
                            multiple
                            required
                        >
                        <button type="submit">
                            ${status === 'revision_requested'
                                ? 'Resubmit Work'
                                : 'Submit Completed Work'}
                        </button>
                        <p class="submission-message" aria-live="polite"></p>
                    </form>
                ` : ''}

            </article>
        `;
    }).join('');
}

function renderClientSubmissions(submissions) {
    const container = el('client-submissions');
    if (!container || currentUser?.role !== 'client') return;

    const select = el('approved-project-select');
    const approved = submissions.filter(item =>
        item.status === 'approved' &&
        item.escrow_address &&
        item.escrow_status === 'Funded'
    );
    const releaseButton = el('release-payment');
    if (select) {
        select.innerHTML = `
            <option value="">Select a client-approved project</option>
            ${approved.map(item => `
                <option value="${Number(item.project_id)}">
                    ${esc(item.title)}
                </option>
            `).join('')}
        `;
    }
    if (releaseButton) releaseButton.disabled = approved.length === 0;

    if (submissions.length === 0) {
        container.innerHTML = '<p>No projects have an assigned freelancer yet.</p>';
        return;
    }

    container.innerHTML = submissions.map(item => {
        const status = item.status || 'not_submitted';
        const awaitingReview = status === 'submitted';

        return `
            <article class="project-card submission-card">
                <span class="tag">
                    ${esc(submissionStatusLabel(status).toUpperCase())}
                </span>
                <h3>${esc(item.title)}</h3>
                <p><strong>Freelancer:</strong> ${esc(item.freelancer_name)}</p>
                <p><strong>Submission status:</strong>
                    ${esc(submissionStatusLabel(status))}
                </p>
                <p><strong>Escrow status:</strong>
                    <span id="escrow-status-${Number(item.project_id)}">
                        ${esc(item.escrow_status || 'Not deployed')}
                    </span>
                </p>
                ${item.escrow_address ? `
                    <p><strong>Escrow contract:</strong>
                        ${esc(item.escrow_address)}
                    </p>
                    <p><strong>Funding transaction:</strong>
                        ${esc(item.escrow_funding_tx_hash || 'Not recorded')}
                    </p>
                    ${item.escrow_release_tx_hash ? `
                        <p><strong>Release transaction:</strong>
                            ${esc(item.escrow_release_tx_hash)}
                        </p>
                    ` : ''}
                ` : ''}
                ${item.message ? `
                    <p><strong>Submission message:</strong></p>
                    <p>${esc(item.message)}</p>
                ` : ''}
                ${item.review_message ? `
                    <p><strong>Your previous review:</strong></p>
                    <p>${esc(item.review_message)}</p>
                ` : ''}
                ${renderSubmissionFiles(item.files)}
                ${awaitingReview ? `
                    <label>Revision request details (required only for revisions)</label>
                    <textarea
                        class="review-message"
                        data-submission-id="${Number(item.submission_id)}"
                        maxlength="5000"
                        placeholder="Explain what needs to be changed..."
                    ></textarea>
                    <button
                        type="button"
                        class="review-submission"
                        data-project-id="${Number(item.project_id)}"
                        data-submission-id="${Number(item.submission_id)}"
                        data-review-status="approved"
                    >Approve Work</button>
                    <button
                        type="button"
                        class="review-submission"
                        data-project-id="${Number(item.project_id)}"
                        data-submission-id="${Number(item.submission_id)}"
                        data-review-status="revision_requested"
                    >Request Revision</button>
                ` : ''}
            </article>
        `;
    }).join('');
}

function renderFundingProjectOptions(projects) {
    const select = el('fund-project-select');
    if (!select || currentUser?.role !== 'client') return;

    const eligibleProjects = projects.filter(project =>
        String(project.client_id) === String(currentUser.id) &&
        project.status === 'in_progress' &&
        project.freelancer_id &&
        !project.escrow_address
    );
    const previousValue = select.value;
    select.innerHTML = `
        <option value="">Select an accepted project</option>
        ${eligibleProjects.map(project => `
            <option value="${Number(project.id)}">
                ${esc(project.title)}
            </option>
        `).join('')}
    `;
    if (eligibleProjects.some(project => String(project.id) === previousValue)) {
        select.value = previousValue;
    }

    const updateFields = () => {
        const project = eligibleProjects.find(
            item => Number(item.id) === Number(select.value)
        );
        const freelancerAddress = el('freelancer-address');
        const amount = el('escrow-amount');
        const fundButton = el('fund-escrow');
        const message = el('funding-message');
        const hasPendingRegistration =
            Boolean(fundButton?.dataset.pendingRegistration);

        if (freelancerAddress) {
            freelancerAddress.value =
                project?.freelancer_wallet_address || '';
        }

        if (message) {
            if (!project) {
                message.textContent =
                    eligibleProjects.length === 0
                        ? 'No accepted projects are available for escrow funding.'
                        : '';
            } else if (!project.freelancer_wallet_address) {
                message.textContent =
                    'The assigned freelancer must connect their Sepolia wallet first.';
            } else if (!currentUser.wallet_address) {
                message.textContent =
                    'Connect your client wallet on Sepolia before funding.';
            } else if (!isValidEthAmount(amount?.value)) {
                message.textContent = 'Enter the ETH amount to fund.';
            } else {
                message.textContent = '';
            }
        }

        if (fundButton) {
            fundButton.disabled = !hasPendingRegistration && (
                !project ||
                !project.freelancer_wallet_address ||
                !currentUser.wallet_address ||
                !isValidEthAmount(amount?.value)
            );
        }
    };

    if (select.dataset.changeBound !== 'true') {
        select.addEventListener('change', () => {
            const amount = el('escrow-amount');
            if (amount) amount.value = '';
            updateFields();
        });
        select.dataset.changeBound = 'true';
    }
    const amount = el('escrow-amount');
    if (amount && amount.dataset.inputBound !== 'true') {
        amount.addEventListener('input', updateFields);
        amount.dataset.inputBound = 'true';
    }
    updateFields();
}

async function refreshEscrowStatuses(submissions) {
    const escrowProjects = submissions.filter(item => item.escrow_address);
    if (escrowProjects.length === 0) return;

    const setStatus = (project, value) => {
        const statusElement = el('escrow-status-' + project.project_id);
        if (statusElement) statusElement.textContent = value;
    };
    const provider = getMetaMaskProvider();
    if (!provider || !window.ethers) {
        escrowProjects.forEach(project => {
            setStatus(
                project,
                `${project.escrow_status || 'Unknown'} (stored; live Sepolia status unavailable)`
            );
        });
        return;
    }

    try {
        const chainId = await provider.request({ method: 'eth_chainId' });
        if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
            escrowProjects.forEach(project => {
                setStatus(
                    project,
                    `${project.escrow_status || 'Unknown'} (switch to Sepolia for live status)`
                );
            });
            return;
        }

        const [abi, ethersProvider] = await Promise.all([
            loadEscrowAbi(),
            Promise.resolve(new ethers.BrowserProvider(provider))
        ]);
        const statusNames = ['Funded', 'Disputed', 'Released', 'Refunded'];
        await Promise.all(escrowProjects.map(async project => {
            try {
                const contract = new ethers.Contract(
                    project.escrow_address,
                    abi,
                    ethersProvider
                );
                const status = await contract.status();
                setStatus(
                    project,
                    statusNames[Number(status)] || 'Unknown'
                );
            } catch (error) {
                console.error(
                    `Unable to read escrow status for project ${project.project_id}:`,
                    error
                );
                setStatus(
                    project,
                    `${project.escrow_status || 'Unknown'} (live status unavailable)`
                );
            }
        }));
    } catch (error) {
        console.error('Unable to refresh Sepolia escrow statuses:', error);
        escrowProjects.forEach(project => {
            setStatus(
                project,
                `${project.escrow_status || 'Unknown'} (live status unavailable)`
            );
        });
    }
}

// ==========================================
// MARKETPLACE - LOAD PROJECTS
// ==========================================

async function loadProjects() {
    const container = el('projects');
    if (!container) return;

    const refreshButton = el('refresh');

    try {
        if (refreshButton) {
            refreshButton.disabled = true;
            refreshButton.textContent = 'Refreshing...';
        }

        container.innerHTML = '<p class="muted">Loading projects...</p>';

        const projects = await api('/api/projects');
        loadedProjects = projects;
        mySubmissions = await api('/api/my/submissions');
        renderMyWork(mySubmissions);
        renderClientSubmissions(mySubmissions);
        renderFundingProjectOptions(projects);
        await refreshEscrowStatuses(mySubmissions);

        if (!Array.isArray(projects) || projects.length === 0) {
            container.innerHTML =
                '<p class="muted">No projects available yet.</p>';

            const count = el('available-project-count');
            if (count) count.textContent = '0';

            const clientCount = el('client-project-count');
            if (clientCount) clientCount.textContent = '0';

            const activeCount = el('active-project-count');
            if (activeCount) activeCount.textContent = '0';

            return;
        }

        const appliedProjects = getAppliedProjects();

        const myProjects = projects.filter(
            project =>
                currentUser?.role === 'client' &&
                String(project.client_id) === String(currentUser.id)
        );

        const activeProjects = myProjects.filter(
            project =>
                String(project.status || '').toLowerCase() === 'in_progress'
        );

        const clientCount = el('client-project-count');
        if (clientCount) clientCount.textContent = myProjects.length;

        const activeCount = el('active-project-count');
        if (activeCount) activeCount.textContent = activeProjects.length;

        const count = el('available-project-count');

        if (count) {
            count.textContent = projects.filter(
                project =>
                    String(project.status || 'open').toLowerCase() === 'open'
            ).length;
        }

        container.innerHTML = projects.map((project) => {
            const status = String(project.status || 'open').toLowerCase();
            const isOpen = status === 'open';
            const isFreelancer = currentUser?.role === 'freelancer';
            const isClient = currentUser?.role === 'client';

            const isOwner =
                isClient &&
                String(project.client_id) === String(currentUser.id);

            const alreadyApplied =
                appliedProjects.includes(Number(project.id));

            let applicationSection = '';

            if (isFreelancer && isOpen && alreadyApplied) {
                applicationSection = `
                    <p class="application-success">
                        ✓ Application submitted
                    </p>
                `;

            } else if (isFreelancer && isOpen) {
                applicationSection = `
                    <form class="proposal-form"
                          data-project-id="${Number(project.id)}">

                        <h4>Apply for this project</h4>

                        <label>Cover Letter</label>

                        <textarea
                            name="cover_letter"
                            placeholder="Explain why you are suitable for this project..."
                            minlength="10"
                            required
                        ></textarea>

                        <label>Your Bid (INR)</label>

                        <input
                            type="number"
                            name="bid"
                            min="0.01"
                            step="0.01"
                            value="${Number(project.budget) || ''}"
                            required
                        >

                        <button type="submit" class="apply-button">
                            Apply Now
                        </button>

                        <p class="application-message"
                           aria-live="polite"></p>

                    </form>
                `;

            } else if (isOwner) {
                applicationSection = `
                    <button
                        type="button"
                        class="view-proposals"
                        data-project-id="${Number(project.id)}"
                    >
                        View Applications
                    </button>

                    <div
                        class="proposal-list"
                        id="proposals-${Number(project.id)}"
                        hidden
                    ></div>
                `;
            }

            return `
                <article class="project-card">

                    <span class="tag">
                        ${esc(status.toUpperCase())}
                    </span>

                    <h3>${esc(project.title)}</h3>

                    <p class="muted">
                        ${esc(project.description)}
                    </p>

                    <p class="budget">
                        ${formatInr(Number(project.budget || 0))}
                        <small>budget</small>
                    </p>

                    <p class="muted">
                        Posted by ${esc(project.client_name || 'Client')}
                    </p>

                    ${applicationSection}

                </article>
            `;
        }).join('');

    } catch (error) {
        container.innerHTML = `
            <p class="muted">
                Unable to load projects: ${esc(error.message)}
            </p>
        `;

        console.error('Marketplace error:', error);

    } finally {
        if (refreshButton) {
            refreshButton.disabled = false;
            refreshButton.textContent = 'Refresh Projects';
        }
    }
}

// ==========================================
// FREELANCER - SUBMIT APPLICATION
// ==========================================

function setupApplications() {
    const container = el('projects');

    if (!container) return;

    container.addEventListener('submit', async (event) => {
        const form = event.target.closest('.proposal-form');

        if (!form) return;

        event.preventDefault();

        if (currentUser?.role !== 'freelancer') {
            msg('Only freelancers can apply for projects.');
            return;
        }

        const projectId = Number(form.dataset.projectId);
        const formData = getFormData(form);

        const messageElement =
            form.querySelector('.application-message');

        const submitButton =
            form.querySelector('button[type="submit"]');

        try {
            if (submitButton) {
                submitButton.disabled = true;
                submitButton.textContent = 'Submitting...';
            }

            if (messageElement) {
                messageElement.textContent =
                    'Submitting your application...';
            }

            await api('/api/projects/' + projectId + '/proposals', {
                method: 'POST',
                body: JSON.stringify({
                    cover_letter: formData.cover_letter.trim(),
                    bid: Number(formData.bid)
                })
            });

            markProjectApplied(projectId);

            form.innerHTML = `
                <p class="application-success">
                    ✓ Your application was submitted successfully!
                </p>
            `;

        } catch (error) {
            if (messageElement) {
                messageElement.textContent = error.message;
            }

            if (submitButton) {
                submitButton.disabled = false;
                submitButton.textContent = 'Apply Now';
            }
        }
    });
}

// ==========================================
// CLIENT - REVIEW FREELANCER APPLICATIONS
// ==========================================

function setupClientProposalReview() {
    const container = el('projects');

    if (!container) return;

    container.addEventListener('click', async (event) => {

        // VIEW APPLICATIONS

        const viewButton = event.target.closest('.view-proposals');

        if (viewButton) {
            const projectId = Number(viewButton.dataset.projectId);
            const panel = el('proposals-' + projectId);

            if (!panel) return;

            if (!panel.hidden) {
                panel.hidden = true;
                viewButton.textContent = 'View Applications';
                return;
            }

            panel.hidden = false;

            if (panel.dataset.loaded === 'true') {
                viewButton.textContent = 'Hide Applications';
                return;
            }

            try {
                viewButton.disabled = true;
                viewButton.textContent = 'Loading...';

                panel.innerHTML =
                    '<p>Loading applications...</p>';

                const proposals = await api(
                    '/api/projects/' + projectId + '/proposals'
                );

                if (!Array.isArray(proposals) || proposals.length === 0) {

                    panel.innerHTML = `
                        <p>No applications received for this project yet.</p>
                    `;

                } else {

                    panel.innerHTML = `
                        <h4>Freelancer Applications (${proposals.length})</h4>

                        ${proposals.map((proposal) => {

                            const status = String(
                                proposal.status || 'pending'
                            ).toLowerCase();

                            return `
                                <article class="proposal-card">

                                    <h4>
                                        ${esc(
                                            proposal.freelancer_name ||
                                            'Freelancer'
                                        )}
                                    </h4>

                                    <p>
                                        <strong>Proposed Bid:</strong>
                                        ${formatInr(Number(proposal.bid || 0))}
                                    </p>

                                    <p><strong>Cover Letter:</strong></p>

                                    <p>${esc(proposal.cover_letter)}</p>

                                    <p>
                                        <strong>Status:</strong>
                                        ${esc(status.toUpperCase())}
                                    </p>

                                    ${
                                        status === 'pending'
                                        ? `
                                            <button
                                                type="button"
                                                class="accept-proposal"
                                                data-proposal-id="${Number(proposal.id)}"
                                            >
                                                Accept Proposal
                                            </button>
                                        `
                                        : ''
                                    }

                                </article>
                            `;
                        }).join('')}
                    `;
                }

                panel.dataset.loaded = 'true';
                viewButton.textContent = 'Hide Applications';

            } catch (error) {

                panel.innerHTML = `
                    <p>
                        Unable to load applications:
                        ${esc(error.message)}
                    </p>
                `;

                viewButton.textContent = 'Try Again';

            } finally {
                viewButton.disabled = false;
            }

            return;
        }

        // ACCEPT PROPOSAL

        const acceptButton = event.target.closest('.accept-proposal');

        if (acceptButton) {

            const proposalId = Number(
                acceptButton.dataset.proposalId
            );

            const confirmed = window.confirm(
                'Are you sure you want to accept this freelancer proposal?'
            );

            if (!confirmed) return;

            try {
                acceptButton.disabled = true;
                acceptButton.textContent = 'Accepting...';

                const result = await api(
                    '/api/proposals/' + proposalId + '/accept',
                    {
                        method: 'POST'
                    }
                );

                alert(
                    result.message ||
                    'Proposal accepted successfully!'
                );

                await loadProjects();

            } catch (error) {

                alert(
                    'Unable to accept proposal: ' + error.message
                );

                acceptButton.disabled = false;
                acceptButton.textContent = 'Accept Proposal';
            }
        }
    });
}

async function downloadSubmissionFile(button) {
    try {
        button.disabled = true;
        const response = await fetch(
            API + '/api/submission-files/' + Number(button.dataset.fileId),
            { headers: { Authorization: 'Bearer ' + token } }
        );
        if (!response.ok) {
            let result = {};
            try {
                result = await response.json();
            } catch {
                result = {};
            }
            throw new Error(result.detail || 'Unable to download file.');
        }

        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = button.dataset.fileName || 'submission-file';
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
        alert('Unable to download submission file: ' + error.message);
    } finally {
        button.disabled = false;
    }
}

function setupSubmissionWorkflow() {
    const workContainer = el('my-applications');
    if (workContainer) {
        workContainer.addEventListener('click', (event) => {
            const downloadButton = event.target.closest(
                '.download-submission-file'
            );
            if (downloadButton) downloadSubmissionFile(downloadButton);
        });

        workContainer.addEventListener('submit', async (event) => {
            const form = event.target.closest('.work-submission-form');
            if (!form) return;

            event.preventDefault();
            const messageElement = form.querySelector('.submission-message');
            const submitButton = form.querySelector('button[type="submit"]');

            try {
                if (submitButton) {
                    submitButton.disabled = true;
                    submitButton.textContent = 'Submitting...';
                }
                if (messageElement) {
                    messageElement.textContent = 'Uploading your work...';
                }

                await api(
                    '/api/projects/' + Number(form.dataset.projectId) + '/submissions',
                    {
                        method: 'POST',
                        body: new FormData(form)
                    }
                );
                await loadProjects();
            } catch (error) {
                if (messageElement) messageElement.textContent = error.message;
                if (submitButton) {
                    submitButton.disabled = false;
                    submitButton.textContent = 'Submit Completed Work';
                }
            }
        });
    }

    const clientContainer = el('client-submissions');
    if (!clientContainer) return;

    clientContainer.addEventListener('click', async (event) => {
        const downloadButton = event.target.closest('.download-submission-file');
        if (downloadButton) {
            await downloadSubmissionFile(downloadButton);
            return;
        }

        const reviewButton = event.target.closest('.review-submission');
        if (!reviewButton) return;

        const reviewStatus = reviewButton.dataset.reviewStatus;
        const submissionId = Number(reviewButton.dataset.submissionId);
        const projectId = Number(reviewButton.dataset.projectId);
        const messageElement = clientContainer.querySelector(
            '.review-message[data-submission-id="' + submissionId + '"]'
        );
        const message = messageElement?.value.trim() || '';

        if (
            reviewStatus === 'revision_requested' &&
            message.length < 5
        ) {
            alert('Explain the requested changes (at least 5 characters).');
            return;
        }
        if (
            reviewStatus === 'approved' &&
            !window.confirm(
                'Approve this submission? Payment release remains a separate MetaMask transaction.'
            )
        ) {
            return;
        }

        try {
            reviewButton.disabled = true;
            await api(
                '/api/projects/' + projectId + '/submissions/' +
                submissionId + '/review',
                {
                    method: 'POST',
                    body: JSON.stringify({
                        status: reviewStatus,
                        message
                    })
                }
            );
            await loadProjects();
        } catch (error) {
            alert('Unable to review submission: ' + error.message);
            reviewButton.disabled = false;
        }
    });
}

// ==========================================
// REFRESH PROJECTS
// ==========================================

function setupRefresh() {
    const button = el('refresh');

    if (!button) return;

    button.addEventListener('click', async () => {
        await loadProjects();
    });
}

// ==========================================
// METAMASK CONNECTION - SEPOLIA
// ==========================================

function showWallet(role, address, active = true) {
    const connection = walletConnections[role];
    const config = walletRoles[role];
    const addressElement = el(config.addressId);
    const button = el(config.buttonId);

    if (
        document.body.dataset.page !== role ||
        !/^0x[a-fA-F0-9]{40}$/.test(address) ||
        !addressElement ||
        !button
    ) {
        console.error(
            `[ChainTrust ${role} wallet] Refusing connected state: role, account, or dashboard element is invalid.`,
            { pageRole: document.body.dataset.page, address, addressElement, button }
        );
        clearWallet(role);
        return false;
    }

    connection.address = address;
    connection.authorized = true;
    connection.active = active;

    addressElement.textContent = 'Wallet: ' + address;
    button.textContent = active
        ? config.connectedLabel
        : config.authorizedLabel;

    console.log(`[ChainTrust wallet] dashboard role: ${document.body.dataset.page}`);
    console.log(
        `[ChainTrust ${role} wallet] ${active ? 'selected account' : 'authorized inactive account'}:`,
        address
    );
    console.log(`[ChainTrust ${role} wallet] walletConnections state:`, {
        ...connection
    });
    console.log(
        `[ChainTrust ${role} wallet] address element updated (${config.addressId}):`,
        addressElement
    );
    console.log(`[ChainTrust ${role} wallet] address stored:`, connection.address);
    console.log(
        `[ChainTrust ${role} wallet] dashboard address displayed:`,
        addressElement.textContent
    );

    return true;
}

function clearWallet(role) {
    const connection = walletConnections[role];
    const config = walletRoles[role];

    connection.address = '';
    connection.authorized = false;
    connection.active = false;

    const addressElement = el(config.addressId);
    const button = el(config.buttonId);
    const messageElement = el(config.messageId);

    if (addressElement) {
        addressElement.textContent = 'Wallet: Not connected';
    }

    if (button) {
        button.textContent = config.connectLabel;
    }
    if (messageElement) {
        messageElement.textContent = '';
    }

    console.log(`[ChainTrust ${role} wallet] address stored:`, connection.address);
    console.log(
        `[ChainTrust ${role} wallet] dashboard address displayed:`,
        addressElement ? addressElement.textContent : '(element not found)'
    );
}

function walletMessage(role, message) {
    const config = walletRoles[role];
    const messageElement = el(config.messageId);

    if (messageElement) {
        messageElement.textContent = message;
    }

    console.log(`[ChainTrust ${role} wallet] ${message}`);
}

function getMetaMaskProvider() {
    const injectedProvider = window.ethereum;

    if (!injectedProvider) {
        console.log('[ChainTrust wallet] Selected MetaMask provider: not detected');
        return null;
    }

    const providers = Array.isArray(injectedProvider.providers)
        ? injectedProvider.providers
        : [injectedProvider];
    const provider = providers.find(candidate =>
        candidate?.isMetaMask &&
        typeof candidate.request === 'function'
    ) || null;
    console.log('[ChainTrust wallet] Selected MetaMask provider:', provider);
    console.log(
        '[ChainTrust wallet] MetaMask selectedAddress:',
        provider ? provider.selectedAddress : '(not available)'
    );
    return provider;
}

function getSelectedWalletAccount(accounts, provider) {
    if (!Array.isArray(accounts)) return '';

    const validAccounts = accounts.filter(
        (account) =>
            typeof account === 'string' &&
            /^0x[a-fA-F0-9]{40}$/.test(account)
    );
    if (validAccounts.length === 0) return '';

    const selectedAddress = provider?.selectedAddress;
    const selectedAccount =
        typeof selectedAddress === 'string'
            ? validAccounts.find(
                (account) =>
                    typeof account === 'string' &&
                    account.toLowerCase() === selectedAddress.toLowerCase()
            )
            : null;

    console.log('[ChainTrust wallet] selectedAddress:', selectedAddress || '(not available)');
    console.log('[ChainTrust wallet] account list:', validAccounts);
    console.log('[ChainTrust wallet] selected account:', selectedAccount || (validAccounts.length === 1 ? validAccounts[0] : '(not confirmed)'));

    if (typeof selectedAddress === 'string' && selectedAddress) {
        return selectedAccount || '';
    }

    return validAccounts.length === 1 ? validAccounts[0] : '';
}

function mergeWalletAccounts(...accountLists) {
    const accounts = new Map();

    accountLists.flat().forEach((account) => {
        if (
            typeof account === 'string' &&
            /^0x[a-fA-F0-9]{40}$/.test(account)
        ) {
            accounts.set(account.toLowerCase(), account);
        }
    });

    return Array.from(accounts.values());
}

function findWalletAccount(accounts, expectedAddress) {
    return accounts.find(
        (account) =>
            account.toLowerCase() === expectedAddress.toLowerCase()
    ) || '';
}

async function updateRoleWallet(
    role,
    provider,
    currentAccounts,
    additionalAccounts = [],
    revision
) {
    const connection = walletConnections[role];
    const expectedAddress =
        await getExpectedEscrowRoleAddress(role, provider);

    if (
        revision !== undefined &&
        (revision !== connection.revision || connection.provider !== provider)
    ) {
        return false;
    }

    const authorizedAccounts = mergeWalletAccounts(
        currentAccounts,
        additionalAccounts
    );
    const selectedAccount =
        getSelectedWalletAccount(currentAccounts, provider);
    const authorizedAddress = expectedAddress
        ? findWalletAccount(authorizedAccounts, expectedAddress)
        : selectedAccount;

    if (!authorizedAddress) {
        clearWallet(role);
        walletMessage(
            role,
            expectedAddress
                ? `The ${role} account from the project escrow is not currently authorized in MetaMask. Switch to it and grant access.`
                : `Select a MetaMask account to connect your ${role} wallet.`
        );
        return false;
    }

    const active = Boolean(selectedAccount) && (
        !expectedAddress ||
        selectedAccount.toLowerCase() === expectedAddress.toLowerCase()
    );
    const displayedAddress = active ? selectedAccount : authorizedAddress;

    await api('/api/auth/wallet', {
        method: 'PUT',
        body: JSON.stringify({ wallet_address: displayedAddress })
    });
    currentUser.wallet_address = displayedAddress;
    if (role === 'client') renderFundingProjectOptions(loadedProjects);

    if (!showWallet(role, displayedAddress, active)) {
        walletMessage(role, `Unable to display the authorized ${role} wallet.`);
        return false;
    }

    walletMessage(
        role,
        active
            ? `Connected ${role} wallet: ${selectedAccount}`
            : `${role} wallet is authorized but inactive. Switch MetaMask to this account before transacting.`
    );
    return true;
}

// ==========================================
// UPDATED METAMASK ACCOUNT SELECTION
// ==========================================

async function connectWallet(role) {
    const connection = walletConnections[role];
    const config = walletRoles[role];
    let revision;

    try {
        const provider = getMetaMaskProvider();

        if (!connection || !config) {
            throw new Error('Invalid dashboard wallet role.');
        }

        if (document.body.dataset.page !== role) {
            throw new Error('The wallet role does not match this dashboard.');
        }

        if (!provider) {
            clearWallet(role);
            walletMessage(
                role,
                'MetaMask provider not detected. Please install or unlock MetaMask.'
            );
            return;
        }

        connection.provider = provider;
        revision = ++connection.revision;
        clearWallet(role);
        const button = el(config.buttonId);
        if (button) button.textContent = config.pendingLabel;
        console.log('[ChainTrust wallet] dashboard role:', role);
        console.log('[ChainTrust wallet] walletConnections state:', {
            ...connection
        });

        walletMessage(role, `Select the ${role} account in MetaMask to connect.`);

        await provider.request({
            method: 'wallet_requestPermissions',
            params: [
                {
                    eth_accounts: {}
                }
            ]
        });

        const requestedAccounts = await provider.request({
            method: 'eth_requestAccounts'
        });
        console.log(
            `[ChainTrust ${role} wallet] Account(s) returned by eth_requestAccounts:`,
            requestedAccounts
        );

        const [accounts, chainId] = await Promise.all([
            provider.request({ method: 'eth_accounts' }),
            provider.request({ method: 'eth_chainId' })
        ]);
        console.log(
            `[ChainTrust ${role} wallet] Account(s) returned by eth_accounts:`,
            accounts
        );

        if (revision !== connection.revision || connection.provider !== provider) {
            return;
        }

        if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
            clearWallet(role);
            walletMessage(role, 'Wrong network. Please select Sepolia in MetaMask.');
            return;
        }

        const currentAccounts =
            accounts.length > 0 ? accounts : requestedAccounts;
        const updated = await updateRoleWallet(
            role,
            provider,
            currentAccounts,
            requestedAccounts,
            revision
        );

        if (revision !== connection.revision || connection.provider !== provider) {
            return;
        }

        if (!updated) return;

    } catch (error) {
        if (
            connection &&
            revision !== undefined &&
            revision !== connection.revision
        ) {
            return;
        }

        if (connection && config) clearWallet(role);
        console.error('MetaMask connection error:', error);

        if (error.code === 4001) {
            walletMessage(role, 'You rejected the MetaMask connection request.');
        } else {
            walletMessage(role, error.message || 'Unable to connect MetaMask.');
        }
    }
}

// ==========================================
// SETUP METAMASK WALLET
// ==========================================

function setupWallet() {
    const role = document.body.dataset.page;
    const config = walletRoles[role];

    if (!config) return;

    const connection = walletConnections[role];
    const button = el(config.buttonId);

    if (!button) return;

    if (walletButtonElement !== button) {
        button.addEventListener('click', () => connectWallet(role));
        walletButtonElement = button;
    }

    const provider = getMetaMaskProvider();

    if (!provider) {
        connection.provider = null;
        clearWallet(role);
        button.title = 'MetaMask extension was not detected';
        return;
    }

    connection.provider = provider;
    clearWallet(role);

    const syncWallet = async () => {
        const revision = ++connection.revision;
        try {
            const [accounts, chainId] = await Promise.all([
                provider.request({ method: 'eth_accounts' }),
                provider.request({ method: 'eth_chainId' })
            ]);
            console.log(
                `[ChainTrust ${role} wallet] Initial eth_accounts result:`,
                accounts
            );

            if (revision !== connection.revision || connection.provider !== provider) {
                return false;
            }

            if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
                clearWallet(role);
                walletMessage(role, 'Please switch MetaMask to Sepolia.');
                return false;
            }

            return updateRoleWallet(role, provider, accounts, [], revision);
        } catch (error) {
            if (revision !== connection.revision || connection.provider !== provider) {
                return false;
            }

            console.error(`Unable to read ${role} MetaMask wallet state:`, error);
            clearWallet(role);
            walletMessage(
                role,
                error.message || `Unable to validate ${role} wallet.`
            );
            return false;
        }
    };

    if (connection.listenerProvider !== provider) {
        connection.listenerProvider = provider;

        provider.on('accountsChanged', async (accounts) => {
            if (connection.provider !== provider) return;

            const revision = ++connection.revision;

            if (!accounts || accounts.length === 0) {
                clearWallet(role);
                walletMessage(role, 'Wallet disconnected.');
                return;
            }
            clearWallet(role);
            walletMessage(role, 'Checking the selected account against the escrow role...');

            console.log(
                `[ChainTrust ${role} wallet] Account(s) from accountsChanged:`,
                accounts
            );

            try {
                const chainId = await provider.request({
                    method: 'eth_chainId'
                });

                if (revision !== connection.revision || connection.provider !== provider) {
                    return;
                }

                if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
                    clearWallet(role);
                    walletMessage(role, 'Please switch MetaMask to Sepolia.');
                    return;
                }

                await updateRoleWallet(
                    role,
                    provider,
                    accounts,
                    [],
                    revision
                );
            } catch (error) {
                if (revision !== connection.revision || connection.provider !== provider) {
                    return;
                }

                console.error(`Unable to update MetaMask ${role} account:`, error);
                clearWallet(role);
                walletMessage(
                    role,
                    error.message || 'Unable to update MetaMask account.'
                );
            }
        });

        provider.on('chainChanged', async (chainId) => {
            if (connection.provider !== provider) return;

            if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
                ++connection.revision;
                clearWallet(role);
                walletMessage(role, 'Please switch MetaMask to Sepolia.');
                return;
            }

            if (await syncWallet()) {
                walletMessage(role, 'Sepolia network selected.');
            }
        });

        provider.on('disconnect', () => {
            if (connection.provider !== provider) return;

            ++connection.revision;
            clearWallet(role);
            walletMessage(role, `MetaMask ${role} wallet disconnected.`);
        });
    }

    syncWallet();
}

// ==========================================
// FREELANCER - BLOCKCHAIN DISPUTE
// ==========================================

async function assertEscrowRole(contract, role, signerAddress) {
    if (role !== 'client' && role !== 'freelancer') {
        throw new Error('Unsupported escrow role.');
    }

    const expectedAddress =
        role === 'client'
            ? await contract.client()
            : await contract.freelancer();

    if (
        ethers.getAddress(signerAddress) !==
        ethers.getAddress(expectedAddress)
    ) {
        throw new Error(
            `This wallet does not match the ${role} address stored in this escrow. Switch MetaMask to the correct ${role} account.`
        );
    }

    return expectedAddress;
}

async function loadEscrowAbi() {
    const response = await fetch('./contract-abi.json');
    if (!response.ok) {
        throw new Error('Unable to load contract ABI file.');
    }
    return response.json();
}

async function getExpectedEscrowRoleAddress(role, provider) {
    if (role !== 'client' && role !== 'freelancer') {
        throw new Error('Unsupported escrow role.');
    }

    if (!window.ethers) {
        throw new Error('Ethers.js did not load. Refresh the page.');
    }

    const projects = await api('/api/projects');
    const eligibleProjects = projects.filter(project =>
        role === 'client'
            ? String(project.client_id) === String(currentUser.id)
            : String(project.freelancer_id) === String(currentUser.id)
    );
    const escrowProject = eligibleProjects.find(project => project.escrow_address);
    if (!escrowProject) return '';

    const abi = await loadEscrowAbi();
    const ethersProvider = new ethers.BrowserProvider(provider);
    const network = await ethersProvider.getNetwork();

    if (network.chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const contract = new ethers.Contract(
        escrowProject.escrow_address,
        abi,
        ethersProvider
    );

    const expectedAddress =
        role === 'client'
            ? await contract.client()
            : await contract.freelancer();

    return ethers.getAddress(expectedAddress);
}

async function getRoleSigner(role) {
    const connection = walletConnections[role];
    const provider = connection?.provider;

    if (!provider) {
        throw new Error(`Connect your ${role} wallet before continuing.`);
    }

    if (!window.ethers) {
        throw new Error('Ethers.js did not load. Refresh the page.');
    }

    const [accounts, chainId] = await Promise.all([
        provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_chainId' })
    ]);

    if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
        clearWallet(role);
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const selectedAccount = getSelectedWalletAccount(accounts, provider);

    if (!selectedAccount) {
        clearWallet(role);
        throw new Error(`Connect a MetaMask account to the ${role} dashboard.`);
    }

    if (!connection.active) {
        throw new Error(
            `The ${role} wallet is authorized but inactive. Switch MetaMask to the displayed account and reconnect before transacting.`
        );
    }

    if (
        !connection.address ||
        selectedAccount.toLowerCase() !== connection.address.toLowerCase()
    ) {
        clearWallet(role);
        throw new Error(
            `The selected ${role} account changed. Reconnect and verify the correct wallet before continuing.`
        );
    }

    const ethersProvider = new ethers.BrowserProvider(provider);
    const network = await ethersProvider.getNetwork();

    if (network.chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
        clearWallet(role);
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const signer = await ethersProvider.getSigner(selectedAccount);
    const signerAddress = await signer.getAddress();

    if (ethers.getAddress(signerAddress) !== ethers.getAddress(connection.address)) {
        throw new Error(
            `The transaction signer does not match the displayed ${role} wallet.`
        );
    }

    return { provider, signer, signerAddress };
}

async function assertRoleSignerStillSelected(role, provider, signerAddress) {
    const connection = walletConnections[role];
    const [accounts, chainId] = await Promise.all([
        provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_chainId' })
    ]);

    if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
        clearWallet(role);
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const selectedAccount = getSelectedWalletAccount(accounts, provider);

    if (
        !selectedAccount ||
        !connection.address ||
        ethers.getAddress(selectedAccount) !== ethers.getAddress(signerAddress) ||
        ethers.getAddress(connection.address) !== ethers.getAddress(signerAddress)
    ) {
        clearWallet(role);
        throw new Error(
            `The selected ${role} account changed. Reconnect and verify the correct wallet before continuing.`
        );
    }
}

async function setupClientEscrowFunding() {
    const button = el('fund-escrow');
    if (!button || clientFundingButtonElement === button) return;
    clientFundingButtonElement = button;

    button.addEventListener('click', async () => {
        const messageElement = el('funding-message');
        const hashElement = el('transaction-hash');
        const projectId = Number(el('fund-project-select')?.value);

        try {
            if (
                document.body.dataset.page !== 'client' ||
                currentUser?.role !== 'client'
            ) {
                throw new Error('Only the client can fund an accepted project.');
            }
            if (!projectId) {
                throw new Error('Select an accepted project to fund.');
            }
            if (!window.ethers) {
                throw new Error('Ethers.js did not load. Refresh the page.');
            }

            button.disabled = true;
            button.textContent = 'Preparing Escrow...';

            let registration = null;
            if (button.dataset.pendingRegistration) {
                registration = JSON.parse(button.dataset.pendingRegistration);
                if (Number(registration.project_id) !== projectId) {
                    throw new Error(
                        `Finish registering the already-deployed escrow for project ${registration.project_id} first.`
                    );
                }
            } else {
                const projects = await api('/api/projects');
                const project = projects.find(
                    item => Number(item.id) === projectId
                );
                if (
                    !project ||
                    String(project.client_id) !== String(currentUser.id) ||
                    project.status !== 'in_progress' ||
                    !project.freelancer_id
                ) {
                    throw new Error(
                        'Only an accepted project owned by this client can be funded.'
                    );
                }
                if (project.escrow_address) {
                    throw new Error(
                        'This project already has a registered escrow.'
                    );
                }
                if (!project.freelancer_wallet_address) {
                    throw new Error(
                        'The assigned freelancer must connect their Sepolia wallet first.'
                    );
                }

                const enteredFreelancerAddress =
                    el('freelancer-address')?.value.trim();
                if (!enteredFreelancerAddress) {
                    throw new Error('Enter the assigned freelancer wallet address.');
                }
                const freelancerAddress = ethers.getAddress(
                    enteredFreelancerAddress
                );
                if (
                    freelancerAddress !==
                    ethers.getAddress(project.freelancer_wallet_address)
                ) {
                    throw new Error(
                        "The entered wallet must match the assigned freelancer's registered Sepolia wallet."
                    );
                }
                const ethAmount = el('escrow-amount')?.value.trim();
                if (!isValidEthAmount(ethAmount)) {
                    throw new Error(
                        'Enter an ETH amount greater than zero with up to 18 decimal places.'
                    );
                }
                const amountWei = ethers.parseEther(ethAmount);
                const arbiterAddress = ethers.getAddress(
                    PRECONFIGURED_ARBITER_ADDRESS
                );
                const deadlineDays = Number(
                    el('escrow-deadline-days')?.value
                );
                if (
                    !Number.isInteger(deadlineDays) ||
                    deadlineDays < 1 ||
                    deadlineDays > 3650
                ) {
                    throw new Error(
                        'Enter an escrow deadline between 1 and 3650 days.'
                    );
                }
                if (amountWei <= 0n) {
                    throw new Error(
                        'The ETH escrow amount must be greater than zero.'
                    );
                }

                const { provider, signer, signerAddress } =
                    await getRoleSigner('client');
                if (
                    arbiterAddress === ethers.ZeroAddress ||
                    arbiterAddress === ethers.getAddress(signerAddress) ||
                    arbiterAddress === freelancerAddress
                ) {
                    throw new Error(
                        'The arbiter must be a non-zero wallet different from the client and freelancer.'
                    );
                }

                const ethersProvider = new ethers.BrowserProvider(provider);
                const network = await ethersProvider.getNetwork();
                if (network.chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
                    clearWallet('client');
                    throw new Error(
                        'Wrong network. Please select Sepolia in MetaMask.'
                    );
                }
                const latestBlock = await ethersProvider.getBlock('latest');
                if (!latestBlock) {
                    throw new Error('Unable to read the latest Sepolia block.');
                }
                const deadline = BigInt(latestBlock.timestamp) +
                    BigInt(deadlineDays) * 24n * 60n * 60n;

                await assertRoleSignerStillSelected(
                    'client',
                    provider,
                    signerAddress
                );

                const artifactResponse = await fetch('./contract-artifact.json');
                if (!artifactResponse.ok) {
                    throw new Error(
                        'Unable to load the compiled FreelanceEscrow artifact. Run npm run compile.'
                    );
                }
                const artifact = await artifactResponse.json();
                if (!Array.isArray(artifact.abi) || !artifact.bytecode) {
                    throw new Error(
                        'The compiled FreelanceEscrow artifact is incomplete.'
                    );
                }

                button.textContent = 'Confirm Deployment in MetaMask...';
                if (messageElement) {
                    messageElement.textContent =
                        'Deploying and funding a new escrow on Sepolia. Confirm the constructor transaction in MetaMask.';
                }
                const factory = new ethers.ContractFactory(
                    artifact.abi,
                    artifact.bytecode,
                    signer
                );
                const escrow = await factory.deploy(
                    freelancerAddress,
                    arbiterAddress,
                    deadline,
                    { value: amountWei }
                );
                const deploymentTransaction =
                    escrow.deploymentTransaction();
                if (!deploymentTransaction) {
                    throw new Error(
                        'MetaMask did not return the escrow deployment transaction.'
                    );
                }
                if (hashElement) {
                    hashElement.textContent =
                        'Funding transaction hash: ' + deploymentTransaction.hash;
                }
                const receipt = await deploymentTransaction.wait();
                if (!receipt || receipt.status !== 1) {
                    throw new Error(
                        'The escrow deployment and funding transaction failed.'
                    );
                }
                await escrow.waitForDeployment();
                const contractAddress = await escrow.getAddress();

                const [
                    deployedClient,
                    deployedFreelancer,
                    deployedArbiter,
                    deployedAmount,
                    deployedDeadline,
                    deployedStatus
                ] = await Promise.all([
                    escrow.client(),
                    escrow.freelancer(),
                    escrow.arbiter(),
                    escrow.amount(),
                    escrow.deadline(),
                    escrow.status()
                ]);
                if (
                    ethers.getAddress(deployedClient) !==
                        ethers.getAddress(signerAddress) ||
                    ethers.getAddress(deployedFreelancer) !== freelancerAddress ||
                    ethers.getAddress(deployedArbiter) !== arbiterAddress ||
                    deployedAmount !== amountWei ||
                    deployedDeadline !== deadline ||
                    deployedStatus !== 0n
                ) {
                    throw new Error(
                        'The deployed escrow does not match the selected client, freelancer, arbiter, amount, deadline, and funded status.'
                    );
                }

                await assertRoleSignerStillSelected(
                    'client',
                    provider,
                    signerAddress
                );
                registration = {
                    project_id: projectId,
                    contract_address: contractAddress,
                    funding_tx_hash: deploymentTransaction.hash,
                    amount_wei: amountWei.toString(),
                    freelancer_address: freelancerAddress,
                    arbiter_address: arbiterAddress,
                    deadline: Number(deadline)
                };
                button.dataset.pendingRegistration =
                    JSON.stringify(registration);
            }

            button.textContent = 'Registering Escrow...';
            await api(
                '/api/projects/' + projectId + '/escrow',
                {
                    method: 'POST',
                    body: JSON.stringify({
                        contract_address: registration.contract_address,
                        funding_tx_hash: registration.funding_tx_hash,
                        amount_wei: registration.amount_wei,
                        freelancer_address: registration.freelancer_address,
                        arbiter_address: registration.arbiter_address,
                        deadline: registration.deadline
                    })
                }
            );
            delete button.dataset.pendingRegistration;
            if (messageElement) {
                messageElement.textContent =
                    'Escrow deployed, funded, and registered for this project on Sepolia.';
            }
            await loadProjects();
        } catch (error) {
            console.error('Client escrow deployment error:', error);
            if (messageElement) {
                const pending = button.dataset.pendingRegistration
                    ? ' The escrow is already deployed; retry to register it without deploying another.'
                    : '';
                messageElement.textContent =
                    (error.reason ||
                        error.shortMessage ||
                        error.message ||
                        'Unable to deploy and fund the escrow.') + pending;
            }
        } finally {
            button.disabled = false;
            button.textContent = button.dataset.pendingRegistration
                ? 'Retry Escrow Registration'
                : 'Fund Escrow';
            renderFundingProjectOptions(loadedProjects);
        }
    });
}

async function setupClientEscrowActions() {
    const button = el('release-payment');

    if (!button) return;
    if (clientReleaseButtonElement === button) return;
    clientReleaseButtonElement = button;

    button.addEventListener('click', async () => {
        const messageElement = el('transaction-message');
        const hashElement = el('transaction-hash');
        const statusElement = el('escrow-status');
        let releasedOnChain = false;

        try {
            if (
                document.body.dataset.page !== 'client' ||
                currentUser?.role !== 'client'
            ) {
                throw new Error(
                    'Only the client account can release payment from this dashboard.'
                );
            }

            const projectId = Number(el('approved-project-select')?.value);
            if (!projectId) {
                throw new Error(
                    'Select a project with an approved submission before releasing payment.'
                );
            }
            const submissions = await api('/api/my/submissions');
            const approvedSubmission = submissions.find(submission =>
                Number(submission.project_id) === projectId &&
                submission.status === 'approved' &&
                submission.escrow_address
            );
            if (!approvedSubmission) {
                throw new Error(
                    'This project must have an approved submission and a registered escrow.'
                );
            }

            button.disabled = true;
            button.textContent = 'Checking Contract...';

            const { provider, signer, signerAddress } =
                await getRoleSigner('client');
            const abi = await loadEscrowAbi();
            const contract = new ethers.Contract(
                approvedSubmission.escrow_address,
                abi,
                signer
            );

            await assertEscrowRole(contract, 'client', signerAddress);

            const currentStatus = await contract.status();

            if (statusElement) {
                statusElement.textContent =
                    'Escrow Status: ' +
                    (['Funded', 'Disputed', 'Released', 'Refunded'][
                        Number(currentStatus)
                    ] || 'Unknown');
            }

            if (currentStatus !== 0n) {
                throw new Error(
                    'Payment can only be released while the escrow status is Funded.'
                );
            }

            await assertRoleSignerStillSelected(
                'client',
                provider,
                signerAddress
            );

            button.textContent = 'Confirm in MetaMask...';

            if (messageElement) {
                messageElement.textContent =
                    'Please confirm the release transaction in MetaMask.';
            }

            const transaction = await contract.release();

            if (hashElement) {
                hashElement.textContent =
                    'Transaction Hash: ' + transaction.hash;
            }

            if (messageElement) {
                messageElement.textContent =
                    'Transaction submitted. Waiting for Sepolia confirmation...';
            }

            const receipt = await transaction.wait();

            if (!receipt || receipt.status !== 1) {
                throw new Error('The blockchain transaction failed.');
            }
            releasedOnChain = true;

            if (statusElement) {
                statusElement.textContent = 'Escrow Status: Released';
            }
            const projectStatusElement = el(
                'escrow-status-' + projectId
            );
            if (projectStatusElement) {
                projectStatusElement.textContent = 'Released';
            }

            if (messageElement) {
                messageElement.textContent =
                    'Payment successfully released on Ethereum Sepolia!';
            }
            try {
                await api(
                    '/api/projects/' + projectId + '/escrow/release',
                    {
                        method: 'POST',
                        body: JSON.stringify({
                            transaction_hash: transaction.hash
                        })
                    }
                );
                await loadProjects();
            } catch (error) {
                console.error(
                    'Escrow release succeeded on-chain but could not be recorded:',
                    error
                );
                if (messageElement) {
                    messageElement.textContent =
                        'Payment was released on Sepolia, but the backend could not record the transaction: ' +
                        error.message;
                }
            }
        } catch (error) {
            console.error('Client release transaction error:', error);

            if (messageElement) {
                messageElement.textContent =
                    error.reason ||
                    error.shortMessage ||
                    error.message ||
                    'Unable to release payment.';
            }
        } finally {
            button.disabled = releasedOnChain;
            button.textContent = 'Release Payment';
        }
    });
}

async function setupFreelancerDispute() {
    const button = el('raise-dispute');

    if (!button) return;
    if (freelancerDisputeButtonElement === button) return;
    freelancerDisputeButtonElement = button;

    button.addEventListener('click', async () => {
        const reasonElement = el('dispute-reason');
        const messageElement = el('transaction-message');
        const hashElement = el('transaction-hash');
        const statusElement = el('escrow-status');
        const reason = reasonElement?.value.trim();

        try {
            if (
                document.body.dataset.page !== 'freelancer' ||
                currentUser?.role !== 'freelancer'
            ) {
                throw new Error(
                    'Only the freelancer account can raise a dispute from this dashboard.'
                );
            }

            const connection = walletConnections.freelancer;
            const provider = connection.provider;

            if (!provider) {
                throw new Error('Connect your Freelancer Wallet before raising a dispute.');
            }

            if (!window.ethers) {
                throw new Error('Ethers.js did not load. Refresh the page.');
            }

            if (!reason || reason.length < 10) {
                throw new Error(
                    'Please enter a dispute reason with at least 10 characters.'
                );
            }
            const projectId = Number(el('dispute-project-select')?.value);
            const project = mySubmissions.find(
                item =>
                    Number(item.project_id) === projectId &&
                    item.escrow_address
            );
            if (!project) {
                throw new Error(
                    'Select one of your projects with a registered escrow.'
                );
            }

            button.disabled = true;
            button.textContent = 'Checking Contract...';

            if (messageElement) {
                messageElement.textContent =
                    'Connecting to the Sepolia smart contract...';
            }

            const [accounts, chainId] = await Promise.all([
                provider.request({ method: 'eth_accounts' }),
                provider.request({ method: 'eth_chainId' })
            ]);

            if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
                clearWallet('freelancer');
                throw new Error(
                    'Wrong network. Please select Sepolia in MetaMask.'
                );
            }

            const selectedAccount =
                getSelectedWalletAccount(accounts, provider);

            if (!selectedAccount) {
                clearWallet('freelancer');
                throw new Error('Connect a MetaMask account before raising a dispute.');
            }

            if (
                !connection.address ||
                selectedAccount.toLowerCase() !== connection.address.toLowerCase()
            ) {
                clearWallet('freelancer');
                throw new Error(
                    'MetaMask account changed. Reconnect the Freelancer Wallet and verify the selected account.'
                );
            }

            const ethersProvider = new ethers.BrowserProvider(provider);
            const network = await ethersProvider.getNetwork();

            if (network.chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
                clearWallet('freelancer');
                throw new Error(
                    'Wrong network. Please select Sepolia in MetaMask.'
                );
            }

            const signer = await ethersProvider.getSigner(selectedAccount);
            const signerAddress = await signer.getAddress();

            if (
                ethers.getAddress(signerAddress) !==
                ethers.getAddress(connection.address)
            ) {
                throw new Error(
                    'The transaction signer does not match the wallet displayed on the dashboard.'
                );
            }

            const abi = await loadEscrowAbi();

            const contract = new ethers.Contract(
                project.escrow_address,
                abi,
                signer
            );

            await assertEscrowRole(contract, 'freelancer', signerAddress);

            const currentStatus = await contract.status();

            const statusNames = [
                'Funded',
                'Disputed',
                'Released',
                'Refunded'
            ];

            if (statusElement) {
                statusElement.textContent =
                    'Escrow Status: ' +
                    (statusNames[Number(currentStatus)] || 'Unknown');
            }

            if (currentStatus !== 0n) {
                throw new Error(
                    'A dispute can only be raised while the escrow status is Funded.'
                );
            }

            const [latestAccounts, latestChainId] = await Promise.all([
                provider.request({ method: 'eth_accounts' }),
                provider.request({ method: 'eth_chainId' })
            ]);
            const latestSelectedAccount =
                getSelectedWalletAccount(latestAccounts, provider);

            if (
                latestChainId.toLowerCase() !== SEPOLIA_CHAIN_ID ||
                !latestSelectedAccount ||
                ethers.getAddress(latestSelectedAccount) !==
                    ethers.getAddress(signerAddress) ||
                ethers.getAddress(connection.address) !==
                    ethers.getAddress(signerAddress)
            ) {
                throw new Error(
                    'MetaMask account or network changed. Confirm the displayed wallet and Sepolia network, then try again.'
                );
            }

            button.textContent = 'Confirm in MetaMask...';

            if (messageElement) {
                messageElement.textContent =
                    'Please confirm the dispute transaction in MetaMask.';
            }

            const transaction = await contract.raiseDispute(reason);

            if (hashElement) {
                hashElement.textContent =
                    'Transaction Hash: ' + transaction.hash;
            }

            if (messageElement) {
                messageElement.textContent =
                    'Transaction submitted. Waiting for Sepolia confirmation...';
            }

            const receipt = await transaction.wait();

            if (!receipt || receipt.status !== 1) {
                throw new Error('The blockchain transaction failed.');
            }

            if (statusElement) {
                statusElement.textContent = 'Escrow Status: Disputed';
            }
            const projectStatusElement = el(
                'escrow-status-' + projectId
            );
            if (projectStatusElement) {
                projectStatusElement.textContent = 'Disputed';
            }

            if (messageElement) {
                messageElement.textContent =
                    'Dispute successfully recorded on Ethereum Sepolia!';
            }

            reasonElement.value = '';

        } catch (error) {
            console.error('Dispute transaction error:', error);

            if (messageElement) {
                messageElement.textContent =
                    error.reason ||
                    error.shortMessage ||
                    error.message ||
                    'Unable to submit dispute.';
            }

        } finally {
            button.disabled = false;
            button.textContent = 'Raise Dispute';
        }
    });
}

function renderArbiterDisputes() {
    const container = el('arbiter-disputes');
    if (!container) return;

    if (arbiterDisputes.length === 0) {
        container.innerHTML = '<p>No disputed escrows for the configured Arbiter.</p>';
        return;
    }

    const walletAuthorized =
        arbiterWalletAddress.toLowerCase() ===
        PRECONFIGURED_ARBITER_ADDRESS.toLowerCase();
    container.innerHTML = arbiterDisputes.map(project => `
        <article class="project-card">
            <span class="tag">DISPUTED (1)</span>
            <h3>${esc(project.title)}</h3>
            <p><strong>Escrow amount:</strong>
                ${esc(formatEscrowAmount(project.escrow_amount_wei))} ETH
            </p>
            <p><strong>Contract address:</strong><br>
                <code>${esc(project.escrow_address)}</code>
            </p>
            <p><strong>Arbiter:</strong>
                ${esc(project.escrow_arbiter_address)}
            </p>
            <div class="arbiter-actions">
                <button
                    type="button"
                    data-project-id="${Number(project.project_id)}"
                    data-release-to-freelancer="true"
                    ${!walletAuthorized || arbiterActionInProgress ? 'disabled' : ''}
                >Release Payment</button>
                <button
                    type="button"
                    data-project-id="${Number(project.project_id)}"
                    data-release-to-freelancer="false"
                    ${!walletAuthorized || arbiterActionInProgress ? 'disabled' : ''}
                >Refund Client</button>
            </div>
        </article>
    `).join('');
}

function clearArbiterWallet(message) {
    arbiterWalletProvider = null;
    arbiterWalletAddress = '';

    const addressElement = el('arbiter-wallet-address');
    const connectButton = el('connect-arbiter-wallet');
    const messageElement = el('arbiter-wallet-message');
    if (addressElement) addressElement.textContent = 'Wallet: Not connected';
    if (connectButton) connectButton.textContent = 'Connect Arbiter Wallet';
    if (messageElement) messageElement.textContent = message || '';
    renderArbiterDisputes();
}

async function getArbiterSigner(providerOverride) {
    const provider = providerOverride || getMetaMaskProvider();
    if (!provider) {
        throw new Error('MetaMask provider not detected.');
    }
    await ensureEthersLoaded();

    const [accounts, chainId] = await Promise.all([
        provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_chainId' })
    ]);
    if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const selectedAccount = getSelectedWalletAccount(accounts, provider);
    if (!selectedAccount) {
        throw new Error('Select the configured Arbiter account in MetaMask.');
    }
    if (
        ethers.getAddress(selectedAccount) !==
        ethers.getAddress(PRECONFIGURED_ARBITER_ADDRESS)
    ) {
        throw new Error(
            'Only the configured Arbiter wallet can resolve disputes.'
        );
    }

    const ethersProvider = new ethers.BrowserProvider(provider);
    const network = await ethersProvider.getNetwork();
    if (network.chainId !== BigInt(SEPOLIA_CHAIN_ID)) {
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    const signer = await ethersProvider.getSigner(selectedAccount);
    const signerAddress = await signer.getAddress();
    if (
        ethers.getAddress(signerAddress) !==
        ethers.getAddress(PRECONFIGURED_ARBITER_ADDRESS)
    ) {
        throw new Error(
            'The transaction signer is not the configured Arbiter wallet.'
        );
    }

    return { provider, signer, signerAddress };
}

async function assertArbiterWalletStillSelected(provider, signerAddress) {
    const [accounts, chainId] = await Promise.all([
        provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_chainId' })
    ]);
    if (chainId.toLowerCase() !== SEPOLIA_CHAIN_ID) {
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }
    const selectedAccount = getSelectedWalletAccount(accounts, provider);
    if (
        !selectedAccount ||
        ethers.getAddress(selectedAccount) !== ethers.getAddress(signerAddress) ||
        ethers.getAddress(signerAddress) !==
            ethers.getAddress(PRECONFIGURED_ARBITER_ADDRESS)
    ) {
        throw new Error(
            'MetaMask account changed. Reconnect the configured Arbiter wallet.'
        );
    }
}

async function connectArbiterWallet() {
    const button = el('connect-arbiter-wallet');
    arbiterConnectionPending = true;
    if (button) {
        button.disabled = true;
        button.textContent = 'Connecting Arbiter Wallet...';
    }

    try {
        const provider = getMetaMaskProvider();
        if (!provider) {
            throw new Error(
                'MetaMask provider not detected. Please install or unlock MetaMask.'
            );
        }

        await ensureEthersLoaded();
        attachArbiterWalletListeners(provider);
        await provider.request({
            method: 'wallet_requestPermissions',
            params: [{ eth_accounts: {} }]
        });
        await provider.request({ method: 'eth_requestAccounts' });
        await syncArbiterWallet(provider);
    } catch (error) {
        let message = error.message || 'Unable to connect the Arbiter wallet.';
        if (error.code === 4001) {
            message = 'You rejected the MetaMask connection request.';
        } else if (error.code === 4100) {
            message =
                'MetaMask did not authorize account access. Select the configured Arbiter wallet and try again.';
        } else if (error.code === -32601) {
            message =
                'MetaMask does not support account selection. Update MetaMask and try again.';
        }
        clearArbiterWallet(message);
    } finally {
        arbiterConnectionPending = false;
        if (button) button.disabled = false;
    }
}

async function syncArbiterWallet(provider, accountsOverride) {
    const [accounts, chainId] = await Promise.all([
        Array.isArray(accountsOverride)
            ? Promise.resolve(accountsOverride)
            : provider.request({ method: 'eth_accounts' }),
        provider.request({ method: 'eth_chainId' })
    ]);
    if (
        typeof chainId !== 'string' ||
        chainId.toLowerCase() !== SEPOLIA_CHAIN_ID
    ) {
        throw new Error('Wrong network. Please select Sepolia in MetaMask.');
    }

    if (!Array.isArray(accounts) || accounts.length === 0) {
        throw new Error(
            'MetaMask did not authorize an account. Select the configured Arbiter wallet and try again.'
        );
    }

    const selectedAccount = getSelectedWalletAccount(accounts, provider);
    if (!selectedAccount) {
        throw new Error(
            'MetaMask did not expose a selected account. Select the configured Arbiter wallet and reconnect.'
        );
    }
    if (
        ethers.getAddress(selectedAccount) !==
        ethers.getAddress(PRECONFIGURED_ARBITER_ADDRESS)
    ) {
        throw new Error(
            `Wrong MetaMask account selected: ${selectedAccount}. Select the configured Arbiter wallet ${PRECONFIGURED_ARBITER_ADDRESS}.`
        );
    }

    const { signerAddress } = await getArbiterSigner(provider);
    arbiterWalletProvider = provider;
    arbiterWalletAddress = signerAddress;

    const addressElement = el('arbiter-wallet-address');
    const connectButton = el('connect-arbiter-wallet');
    const messageElement = el('arbiter-wallet-message');
    if (addressElement) {
        addressElement.textContent = 'Wallet: ' + signerAddress;
    }
    if (connectButton) {
        connectButton.textContent = 'Arbiter Wallet Connected';
    }
    if (messageElement) {
        messageElement.textContent =
            'Configured Arbiter wallet connected on Sepolia.';
    }
    renderArbiterDisputes();
}

function attachArbiterWalletListeners(provider) {
    if (arbiterListenerProvider === provider) return;
    if (typeof provider.on !== 'function') {
        throw new Error(
            'MetaMask account-change events are unavailable. Update MetaMask and reconnect.'
        );
    }

    arbiterListenerProvider = provider;
    provider.on('accountsChanged', accounts => {
        if (arbiterListenerProvider !== provider || arbiterConnectionPending) {
            return;
        }
        syncArbiterWallet(provider, accounts).catch(error => {
            clearArbiterWallet(
                error.message || 'Unable to verify the selected Arbiter account.'
            );
        });
    });
    provider.on('chainChanged', chainId => {
        if (arbiterListenerProvider !== provider || arbiterConnectionPending) {
            return;
        }
        if (
            typeof chainId !== 'string' ||
            chainId.toLowerCase() !== SEPOLIA_CHAIN_ID
        ) {
            clearArbiterWallet(
                'Wrong network. Please select Sepolia in MetaMask.'
            );
            return;
        }
        syncArbiterWallet(provider).catch(error => {
            clearArbiterWallet(
                error.message || 'Unable to verify the Arbiter wallet.'
            );
        });
    });
    provider.on('disconnect', () => {
        if (arbiterListenerProvider !== provider) return;
        clearArbiterWallet('MetaMask disconnected.');
    });
}

async function loadArbiterDisputes() {
    const container = el('arbiter-disputes');
    const refreshButton = el('refresh-arbiter-disputes');
    if (!container) return;

    if (refreshButton) {
        refreshButton.disabled = true;
        refreshButton.textContent = 'Refreshing...';
    }
    container.innerHTML = '<p>Loading disputed escrows...</p>';

    try {
        const disputes = await api('/api/arbiter/disputes');
        if (!Array.isArray(disputes)) {
            throw new Error('The arbiter disputes response was invalid.');
        }
        arbiterDisputes = disputes;
        renderArbiterDisputes();
    } catch (error) {
        console.error('Unable to load disputed escrows:', error);
        container.innerHTML = `
            <p>Unable to load disputed escrows: ${esc(error.message)}</p>
        `;
    } finally {
        if (refreshButton) {
            refreshButton.disabled = false;
            refreshButton.textContent = 'Refresh Disputed Escrows';
        }
    }
}

async function resolveArbiterDispute(projectId, releaseToFreelancer) {
    await ensureEthersLoaded();
    const project = arbiterDisputes.find(
        item => Number(item.project_id) === projectId
    );
    if (!project) {
        throw new Error('The selected disputed escrow is no longer listed.');
    }

    const { provider, signer, signerAddress } = await getArbiterSigner(
        arbiterWalletProvider
    );
    const abi = await loadEscrowAbi();
    const contract = new ethers.Contract(
        project.escrow_address,
        abi,
        signer
    );
    const [contractArbiter, status] = await Promise.all([
        contract.arbiter(),
        contract.status()
    ]);
    if (
        ethers.getAddress(contractArbiter) !==
        ethers.getAddress(PRECONFIGURED_ARBITER_ADDRESS)
    ) {
        throw new Error(
            'This escrow does not use the configured Arbiter wallet.'
        );
    }
    if (status !== 1n) {
        throw new Error(
            `This escrow is no longer disputed (current status ${status.toString()}).`
        );
    }

    await assertArbiterWalletStillSelected(provider, signerAddress);
    const transaction = await contract.resolveDispute(releaseToFreelancer);
    const hashElement = el('arbiter-transaction-hash');
    const messageElement = el('arbiter-transaction-message');
    if (hashElement) {
        hashElement.textContent =
            'Resolution transaction hash: ' + transaction.hash;
    }
    if (messageElement) {
        messageElement.textContent =
            'Waiting for the dispute resolution transaction on Sepolia...';
    }

    const receipt = await transaction.wait();
    if (!receipt || receipt.status !== 1) {
        throw new Error('The dispute resolution transaction failed.');
    }
    if (messageElement) {
        messageElement.textContent = releaseToFreelancer
            ? 'Payment released to the freelancer.'
            : 'Escrow refunded to the client.';
    }
}

function setupArbiterDashboard() {
    const connectButton = el('connect-arbiter-wallet');
    const refreshButton = el('refresh-arbiter-disputes');
    const container = el('arbiter-disputes');
    if (!connectButton || !refreshButton || !container) return;

    connectButton.addEventListener('click', connectArbiterWallet);
    refreshButton.addEventListener('click', loadArbiterDisputes);
    container.addEventListener('click', async event => {
        const button = event.target.closest('button[data-project-id]');
        if (!button || button.disabled || arbiterActionInProgress) return;
        const releaseValue = button.dataset.releaseToFreelancer;
        if (releaseValue !== 'true' && releaseValue !== 'false') return;

        const projectId = Number(button.dataset.projectId);
        if (!Number.isSafeInteger(projectId) || projectId <= 0) return;

        arbiterActionInProgress = true;
        const messageElement = el('arbiter-transaction-message');
        const hashElement = el('arbiter-transaction-hash');
        if (messageElement) {
            messageElement.textContent =
                'Confirm the resolution transaction in MetaMask.';
        }
        if (hashElement) hashElement.textContent = '';
        renderArbiterDisputes();

        try {
            await resolveArbiterDispute(
                projectId,
                releaseValue === 'true'
            );
        } catch (error) {
            console.error('Arbiter dispute resolution error:', error);
            if (messageElement) {
                messageElement.textContent =
                    error.reason ||
                    error.shortMessage ||
                    error.message ||
                    'Unable to resolve this dispute.';
            }
        } finally {
            arbiterActionInProgress = false;
            await loadArbiterDisputes();
        }
    });

    loadArbiterDisputes();
}

// ==========================================
// INITIALIZE APPLICATION
// ==========================================

async function initializeApp() {

    updateSession();

    setupRegister();
    setupLogin();

    const allowed = await checkDashboardAccess();

    if (!allowed) return;

    setupLogout();
    setupMobileMenu();
    setupProjectForm();
    setupRefresh();
    setupApplications();
    setupClientProposalReview();
    setupSubmissionWorkflow();
    setupWallet();
    if (document.body.dataset.page === 'client') {
        setupClientEscrowFunding();
        setupClientEscrowActions();
    }
    setupFreelancerDispute();

    if (document.body.dataset.page === 'arbiter') {
        setupArbiterDashboard();
    }

    if (
        document.body.dataset.page === 'client' ||
        document.body.dataset.page === 'freelancer'
    ) {
        await loadProjects();
    }

    console.log('ChainTrust application initialized.');
}

// ==========================================
// START APPLICATION
// ==========================================

if (document.readyState === 'loading') {

    document.addEventListener(
        'DOMContentLoaded',
        initializeApp
    );

} else {

    initializeApp();

}
