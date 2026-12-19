document.addEventListener('DOMContentLoaded', () => {
    // DOM Elements
    const questionCounterEl = document.getElementById('question-counter');
    const difficultyBadgeEl = document.getElementById('difficulty-badge');
    const questionImageEl = document.getElementById('question-image');
    const imageLoaderEl = document.getElementById('image-loader');
    const imageWrapperEl = document.getElementById('image-wrapper');
    const imageNoteEl = document.getElementById('image-note');
    const imageAreaEl = document.querySelector('.image-area');
    const questionTextEl = document.getElementById('question-text');
    const optionsContainerEl = document.getElementById('options-container');
    const feedbackPanelEl = document.getElementById('feedback-panel');
    const feedbackTitleEl = document.getElementById('feedback-title');
    const feedbackTextEl = document.getElementById('feedback-text');
    const allExplanationsContainerEl = document.getElementById('all-explanations-container');
    const quizRatingSectionEl = document.getElementById('quiz-rating-section');
    const reviewFormContainerEl = document.getElementById('review-form-container');
    const reviewValidationMsgEl = document.getElementById('review-validation-msg');
    const nextBtnEl = document.getElementById('next-btn');
    const quizCardEl = document.getElementById('quiz-card');
    const completionScreenEl = document.getElementById('completion-screen');
    const restartBtnEl = document.getElementById('restart-btn');
    const exportReviewsBtnEl = document.getElementById('export-reviews-btn');
    const exportFinalBtnEl = document.getElementById('export-final-btn');

    // DOM Elements for Stats
    const statCorrectEl = document.getElementById('stat-correct');
    const statIncorrectEl = document.getElementById('stat-incorrect');
    const statTimeEl = document.getElementById('exam-timer');
    const progressLabelEl = document.getElementById('progress-text-label');
    const progressPercentEl = document.getElementById('progress-percentage');
    const progressBarFillEl = document.getElementById('progress-bar-fill');

    // State
    let currentQuestionIndex = 0;
    let score = 0;
    let hasAnswered = false;
    let currentQuestionData = null;
    let currentSelectedKey = null;
    let currentCorrectKey = null;
    let currentNormalizedOptions = [];
    let myCases = [];
    let authToken = null;
    let reviewerName = null;

    // Per-question Timing State
    let questionLoadedTime = null;
    let answerSelectedTime = null;
    let currentTimeToAnswerSec = 0;
    let reviewStep = 1;
    let imageStepStartTime = null;

    // Stats State
    let correctCount = 0;
    let incorrectCount = 0;
    let totalQuestionsAnswered = 0;
    let examStartTime = null;
    let timerInterval = null;

    // Local Storage Key for Reviews
    const TOKEN_KEY = 'pulpal_reviewer_token_v2';
    const storageKey = () => `pulpal_reviews_v2_${reviewerName || 'anon'}`;

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (e) { return null; }
    }
    function storageSet(key, value) {
        try { localStorage.setItem(key, value); } catch (e) { /* storage unavailable */ }
    }
    function storageRemove(key) {
        try { localStorage.removeItem(key); } catch (e) { /* storage unavailable */ }
    }

    function authHeaders(extra = {}) {
        return { ...extra, Authorization: `Bearer ${authToken}` };
    }

    function getStoredReviews() {
        try {
            const raw = storageGet(storageKey());
            return raw ? JSON.parse(raw) : [];
        } catch (e) {
            return [];
        }
    }

    function saveReviewLocally(reviewObj) {
        const list = getStoredReviews();
        const idx = list.findIndex(r => r.item_id === reviewObj.item_id);
        if (idx >= 0) {
            list[idx] = reviewObj;
        } else {
            list.push(reviewObj);
        }
        storageSet(storageKey(), JSON.stringify(list));
    }

    async function exportReviewsJson() {
        let reviews = getStoredReviews();
        try {
            const res = await fetch('/api/me/reviews', { headers: authHeaders() });
            if (res.ok) {
                const serverReviews = await res.json();
                if (Array.isArray(serverReviews) && serverReviews.length > 0) {
                    reviews = serverReviews;
                }
            }
        } catch (e) {
            // Use localStorage reviews if backend unavailable
        }
        const blob = new Blob([JSON.stringify(reviews, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `pulpal_reviews_${reviewerName}_${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    if (exportReviewsBtnEl) {
        exportReviewsBtnEl.addEventListener('click', exportReviewsJson);
    }
    if (exportFinalBtnEl) {
        exportFinalBtnEl.addEventListener('click', exportReviewsJson);
    }

    // Timer Logic
    function startTimer() {
        if (timerInterval) clearInterval(timerInterval);
        examStartTime = Date.now();
        timerInterval = setInterval(() => {
            const elapsedSecs = Math.floor((Date.now() - examStartTime) / 1000);
            const m = String(Math.floor(elapsedSecs / 60)).padStart(2, '0');
            const s = String(elapsedSecs % 60).padStart(2, '0');
            statTimeEl.textContent = `${m}:${s}`;
        }, 1000);
    }

    // Update Stats UI
    function updateStatsUI() {
        if (statCorrectEl) statCorrectEl.textContent = correctCount;
        if (statIncorrectEl) statIncorrectEl.textContent = incorrectCount;
    }

    // Update Progress UI
    function updateProgressUI(totalCases) {
        const total = totalCases || myCases.length || 1;
        const percent = Math.round(((currentQuestionIndex) / total) * 100);
        const clampedPercent = Math.min(100, Math.max(0, percent));
        progressLabelEl.textContent = `Question ${currentQuestionIndex} of ${total}`;
        progressPercentEl.textContent = `${clampedPercent}%`;
        progressBarFillEl.style.width = `${clampedPercent}%`;
    }

    // This reviewer's assigned questions (loaded once after sign-in)
    function generateQuestionData(index) {
        const caseItem = myCases[index];
        return { ...caseItem, total_cases_in_db: myCases.length };
    }

    // Normalize options into [{ key: 'A', text: '...' }, ...]
    function getNormalizedOptions(questionData) {
        if (!questionData || !questionData.options) return [];
        if (Array.isArray(questionData.options)) {
            const keys = ['A', 'B', 'C', 'D'];
            return questionData.options.map((text, idx) => ({
                key: keys[idx] || String(idx + 1),
                text
            }));
        }
        return Object.entries(questionData.options).map(([key, text]) => ({
            key,
            text
        }));
    }

    // Find correct option key ('A', 'B', 'C', or 'D')
    function getCorrectOptionKey(questionData, normalizedOptions) {
        if (questionData.correct_answer && questionData.options && questionData.options[questionData.correct_answer]) {
            return questionData.correct_answer;
        }
        if (questionData.option_analysis) {
            for (const [key, analysis] of Object.entries(questionData.option_analysis)) {
                if (analysis && analysis.is_correct) {
                    return key;
                }
            }
        }
        if (typeof questionData.correctAnswerIndex === 'number' && normalizedOptions[questionData.correctAnswerIndex]) {
            return normalizedOptions[questionData.correctAnswerIndex].key;
        }
        return normalizedOptions[0] ? normalizedOptions[0].key : 'A';
    }

    // Initialize Quiz
    async function initQuiz(startIndex = 0) {
        currentQuestionIndex = startIndex;
        score = 0;
        correctCount = 0;
        incorrectCount = 0;
        totalQuestionsAnswered = 0;
        updateStatsUI();
        startTimer();
        document.querySelector('.exam-dashboard').classList.remove('hidden');
        document.getElementById('quiz-container').classList.remove('hidden');
        quizCardEl.classList.remove('hidden');
        completionScreenEl.classList.add('hidden');
        loadNextQuestion();
    }

    // Load Question
    async function loadNextQuestion() {
        hasAnswered = false;
        reviewStep = 1;
        imageStepStartTime = null;
        currentQuestionIndex++;

        // Reset UI
        feedbackPanelEl.classList.add('hidden');
        feedbackPanelEl.classList.remove('correct-fb', 'incorrect-fb');
        feedbackTextEl.innerHTML = '';
        if (allExplanationsContainerEl) {
            allExplanationsContainerEl.innerHTML = '';
        }
        if (quizRatingSectionEl) {
            quizRatingSectionEl.classList.add('hidden');
        }
        if (reviewFormContainerEl) {
            reviewFormContainerEl.innerHTML = '';
        }
        if (reviewValidationMsgEl) {
            reviewValidationMsgEl.classList.add('hidden');
            reviewValidationMsgEl.textContent = '';
        }
        optionsContainerEl.innerHTML = '';

        // Step 1 has no image box; the question text uses the full width
        if (imageAreaEl) {
            imageAreaEl.classList.add('hidden');
        }
        const lowerSectionEl = document.querySelector('.quiz-lower-section');
        if (lowerSectionEl) lowerSectionEl.classList.remove('hidden');
        if (questionImageEl) {
            questionImageEl.removeAttribute('src');
            questionImageEl.classList.add('hidden');
        }
        if (imageWrapperEl) {
            imageWrapperEl.classList.add('empty-image-space');
        }
        if (imageNoteEl) {
            imageNoteEl.classList.add('hidden');
        }
        if (imageLoaderEl) {
            imageLoaderEl.classList.add('hidden');
        }

        // Loading State
        questionCounterEl.textContent = `Question ${currentQuestionIndex}`;
        questionTextEl.textContent = 'Loading clinical scenario...';

        // Options keep the order set in the question file (already shuffled with a fixed seed)
        currentQuestionData = generateQuestionData(currentQuestionIndex - 1);
        updateProgressUI(currentQuestionData.total_cases_in_db);

        // Question number in this reviewer's own order (arm and source id stay hidden)
        questionCounterEl.textContent = `Question ${currentQuestionIndex} of ${myCases.length}`;

        // Update Question Text
        questionTextEl.textContent = currentQuestionData.question;

        // Render Options
        const normalizedOptions = getNormalizedOptions(currentQuestionData);
        currentNormalizedOptions = normalizedOptions;
        normalizedOptions.forEach(({ key, text }) => {
            const btn = document.createElement('button');
            btn.className = 'option-btn';
            btn.dataset.optionKey = key;

            const keySpan = document.createElement('span');
            keySpan.className = 'option-key';
            keySpan.textContent = key;

            const textSpan = document.createElement('span');
            textSpan.className = 'option-label-text';
            textSpan.textContent = text;

            btn.appendChild(keySpan);
            btn.appendChild(textSpan);
            btn.onclick = () => handleOptionSelect(key, btn, normalizedOptions);
            optionsContainerEl.appendChild(btn);
        });

        // Start timing for answering this question
        questionLoadedTime = performance.now();
        answerSelectedTime = null;
        currentTimeToAnswerSec = 0;
    }

    // Handle Selection
    function handleOptionSelect(selectedKey, selectedBtn, normalizedOptions) {
        if (hasAnswered) return;
        hasAnswered = true;

        // Record time to answer (seconds) and start timing for review
        answerSelectedTime = performance.now();
        currentTimeToAnswerSec = questionLoadedTime
            ? Number(((answerSelectedTime - questionLoadedTime) / 1000).toFixed(2))
            : 0;

        const correctKey = getCorrectOptionKey(currentQuestionData, normalizedOptions);
        currentSelectedKey = selectedKey;
        currentCorrectKey = correctKey;

        const isCorrect = selectedKey === correctKey;
        const allButtons = optionsContainerEl.querySelectorAll('.option-btn');

        // Disable all buttons and highlight correct/incorrect
        allButtons.forEach((btn) => {
            btn.disabled = true;
            const btnKey = btn.dataset.optionKey;
            if (btnKey === correctKey) {
                btn.classList.add('correct');
            } else if (btnKey === selectedKey && !isCorrect) {
                btn.classList.add('incorrect');
            }
        });

        // Show Feedback Panel & Separate Rating Box
        feedbackPanelEl.classList.remove('hidden');
        if (quizRatingSectionEl) {
            quizRatingSectionEl.classList.remove('hidden');
        }

        // Update Stats
        totalQuestionsAnswered++;

        const correctOptionObj = normalizedOptions.find(o => o.key === correctKey);
        const correctOptionTitle = correctOptionObj ? `${correctKey}. ${correctOptionObj.text}` : correctKey;

        if (isCorrect) {
            score++;
            correctCount++;
            feedbackPanelEl.classList.add('correct-fb');
            feedbackTitleEl.textContent = `Correct! (${correctOptionTitle})`;
        } else {
            incorrectCount++;
            feedbackPanelEl.classList.add('incorrect-fb');
            feedbackTitleEl.textContent = `Incorrect — Correct Answer: ${correctOptionTitle}`;
        }
        updateStatsUI();

        // Render explanations for ALL options (A, B, C, D)
        renderAllExplanations(selectedKey, correctKey, normalizedOptions);

        // Render the Reviewer Rating Form
        renderReviewForm(correctKey, normalizedOptions);

        setNextButtonText();
    }

    function finalButtonText() {
        return currentQuestionIndex >= myCases.length ? 'Submit Rating & Finish' : 'Submit Rating & Next Question';
    }

    function setNextButtonText() {
        nextBtnEl.textContent = currentQuestionData.image && reviewStep === 1
            ? 'Continue to Step 2: Radiograph'
            : finalButtonText();
    }

    function showReviewStep(step) {
        reviewStep = step;
        const step1 = document.getElementById('review-step-1');
        const step2 = document.getElementById('review-step-2');
        if (step1) step1.classList.toggle('hidden', step !== 1);
        if (step2) step2.classList.toggle('hidden', step !== 2);
        if (step === 2 && !imageStepStartTime) imageStepStartTime = performance.now();
        hideValidation();

        // Step 2: radiograph sits next to the question stem in the question box;
        // the explanations are put away so the stem, image and rating are together.
        const showImage = step === 2 && Boolean(currentQuestionData.image);
        if (imageAreaEl) imageAreaEl.classList.toggle('hidden', !showImage);
        if (questionImageEl) {
            if (showImage) {
                questionImageEl.src = currentQuestionData.image.split('/').map(encodeURIComponent).join('/');
                questionImageEl.classList.remove('hidden');
            } else {
                questionImageEl.classList.add('hidden');
            }
        }
        if (imageWrapperEl) imageWrapperEl.classList.toggle('empty-image-space', !showImage);
        // Step 2 shows only the stem, the radiograph and the radiograph rating:
        // the answer options, explanations and step-1 ratings are hidden.
        const lowerSectionEl = document.querySelector('.quiz-lower-section');
        if (lowerSectionEl) lowerSectionEl.classList.toggle('hidden', step === 2);

        setNextButtonText();
        const target = step === 2 ? quizCardEl : quizRatingSectionEl;
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    function showValidation(missing) {
        if (!reviewValidationMsgEl) return;
        reviewValidationMsgEl.innerHTML = '';
        const title = document.createElement('strong');
        title.textContent = 'Please complete before continuing:';
        const list = document.createElement('ul');
        missing.forEach(item => {
            const li = document.createElement('li');
            li.textContent = item;
            list.appendChild(li);
        });
        reviewValidationMsgEl.appendChild(title);
        reviewValidationMsgEl.appendChild(list);
        reviewValidationMsgEl.classList.remove('hidden');
    }

    function hideValidation() {
        if (reviewValidationMsgEl) {
            reviewValidationMsgEl.classList.add('hidden');
            reviewValidationMsgEl.innerHTML = '';
        }
    }

    // Everything in step 1 that has not been answered yet
    function missingStep1Items() {
        const missing = [];
        const checked = name => reviewFormContainerEl.querySelector(`input[name="${name}"]:checked`);
        const usefulness = checked('q_usefulness');
        if (!usefulness) missing.push('1. Usefulness of the question');
        if (usefulness && usefulness.value === 'Inappropriate') {
            const reason = document.getElementById('inappropriate-reason-input');
            if (!reason || !reason.value.trim()) missing.push('1. Reason why the question is inappropriate');
        }
        if (!checked('q_difficulty')) missing.push('2. Difficulty of the question');
        currentNormalizedOptions
            .filter(opt => opt.key !== currentCorrectKey)
            .forEach(opt => {
                if (!checked(`distractor_quality_${opt.key}`)) missing.push(`3. Distractor quality for option ${opt.key}`);
            });
        currentNormalizedOptions.forEach(opt => {
            if (!checked(`explanation_accuracy_${opt.key}`)) missing.push(`4. Explanation accuracy for option ${opt.key}`);
        });
        return missing;
    }

    // Everything in step 2 that has not been answered yet
    function missingStep2Items() {
        const missing = [];
        if (!reviewFormContainerEl.querySelector('input[name="image_fit"]:checked')) {
            missing.push('Whether the radiograph fits the case');
        }
        const fit = reviewFormContainerEl.querySelector('input[name="image_fit"]:checked');
        const comment = document.getElementById('image-comment-input');
        if (fit && fit.value === 'Does not fit' && (!comment || !comment.value.trim())) {
            missing.push('Explain why the radiograph does not fit');
        }
        return missing;
    }

    function renderAllExplanations(selectedKey, correctKey, normalizedOptions) {
        if (!allExplanationsContainerEl) return;
        allExplanationsContainerEl.innerHTML = '';

        const analysisMap = currentQuestionData.option_analysis;
        if (!analysisMap || Object.keys(analysisMap).length === 0) {
            feedbackTextEl.textContent = currentQuestionData.feedback || '';
            return;
        }

        feedbackTextEl.textContent = 'Detailed analysis for all diagnostic options:';

        normalizedOptions.forEach(({ key, text }) => {
            const analysis = analysisMap[key];
            if (!analysis) return;

            const isOptCorrect = Boolean(analysis.is_correct);
            const isUserChoice = key === selectedKey;

            const card = document.createElement('div');
            card.className = `option-explanation-card ${isOptCorrect ? 'explanation-correct' : 'explanation-incorrect'} ${isUserChoice ? 'user-selected-card' : ''}`;

            // Header with Option Key, Diagnosis Name, and Badges
            const header = document.createElement('div');
            header.className = 'option-explanation-header';

            const titleWrap = document.createElement('div');
            titleWrap.className = 'option-explanation-title';
            titleWrap.innerHTML = `<span class="exp-option-letter">${key}</span> <span>${text}</span>`;

            const badgesWrap = document.createElement('div');
            badgesWrap.className = 'option-explanation-badges';

            if (isUserChoice) {
                const userBadge = document.createElement('span');
                userBadge.className = 'exp-badge exp-badge-user';
                userBadge.textContent = 'Your Choice';
                badgesWrap.appendChild(userBadge);
            }

            const statusBadge = document.createElement('span');
            statusBadge.className = `exp-badge ${isOptCorrect ? 'exp-badge-correct' : 'exp-badge-incorrect'}`;
            statusBadge.textContent = isOptCorrect ? '✓ Correct (Key)' : '✕ Distractor';
            badgesWrap.appendChild(statusBadge);

            header.appendChild(titleWrap);
            header.appendChild(badgesWrap);
            card.appendChild(header);

            // Explanation Body (Pulpal, Apical, Overall)
            const body = document.createElement('div');
            body.className = 'option-explanation-body';

            if (analysis.pulpal_explanation) {
                const pItem = document.createElement('div');
                pItem.className = 'exp-row';
                pItem.innerHTML = `<strong>Pulpal Diagnosis:</strong> <span>${analysis.pulpal_explanation}</span>`;
                body.appendChild(pItem);
            }

            if (analysis.apical_explanation) {
                const aItem = document.createElement('div');
                aItem.className = 'exp-row';
                aItem.innerHTML = `<strong>Apical Diagnosis:</strong> <span>${analysis.apical_explanation}</span>`;
                body.appendChild(aItem);
            }

            if (analysis.overall_explanation) {
                const oItem = document.createElement('div');
                oItem.className = 'exp-row exp-overall';
                oItem.innerHTML = `<strong>Overall Summary:</strong> <span>${analysis.overall_explanation}</span>`;
                body.appendChild(oItem);
            }

            card.appendChild(body);
            allExplanationsContainerEl.appendChild(card);
        });
    }

    // Render Reviewer Evaluation Form
    function renderReviewForm(correctKey, normalizedOptions) {
        if (!reviewFormContainerEl) return;
        reviewFormContainerEl.innerHTML = '';

        const distractors = normalizedOptions.filter(opt => opt.key !== correctKey);

        const distractorsHtml = distractors.map(opt => `
            <div class="review-subitem" data-distractor-key="${opt.key}">
                <div class="review-subitem-title">
                    <span class="exp-option-letter">${opt.key}</span>
                    <span>${opt.text}</span>
                </div>
                <div class="review-radio-list">
                    <label class="review-radio-option">
                        <input type="radio" name="distractor_quality_${opt.key}" value="Not plausible">
                        <span><strong>Not plausible:</strong> will not be selected by any examinees.</span>
                    </label>
                    <label class="review-radio-option">
                        <input type="radio" name="distractor_quality_${opt.key}" value="Plausible, but easy to eliminate">
                        <span><strong>Plausible, but easy to eliminate:</strong> examinees with minimum amount of knowledge will be able to eliminate this distractor.</span>
                    </label>
                    <label class="review-radio-option">
                        <input type="radio" name="distractor_quality_${opt.key}" value="Difficult to eliminate">
                        <span><strong>Difficult to eliminate:</strong> Only examinees with sufficient amount of knowledge will be able to eliminate this distractor.</span>
                    </label>
                    <label class="review-radio-option">
                        <input type="radio" name="distractor_quality_${opt.key}" value="Cannot eliminate">
                        <span><strong>Cannot eliminate:</strong> The correctness of this distractor is equal to the correctness of the key.</span>
                    </label>
                </div>
            </div>
        `).join('');

        const analysisMap = currentQuestionData.option_analysis || {};
        const explanationsHtml = normalizedOptions.map(opt => {
            const isKey = opt.key === correctKey;
            const analysis = analysisMap[opt.key] || {};
            const expDetailsHtml = `
                <div class="review-exp-preview">
                    ${analysis.pulpal_explanation ? `<div class="exp-row"><strong>Pulpal Diagnosis:</strong> <span>${analysis.pulpal_explanation}</span></div>` : ''}
                    ${analysis.apical_explanation ? `<div class="exp-row"><strong>Apical Diagnosis:</strong> <span>${analysis.apical_explanation}</span></div>` : ''}
                    ${analysis.overall_explanation ? `<div class="exp-row exp-overall"><strong>Overall Summary:</strong> <span>${analysis.overall_explanation}</span></div>` : ''}
                </div>
            `;
            return `
            <div class="review-subitem" data-explanation-key="${opt.key}">
                <div class="review-subitem-title">
                    <span class="exp-option-letter ${isKey ? 'letter-key' : 'letter-distractor'}">${opt.key}</span>
                    <span>Explanation for Option ${opt.key}: ${opt.text} ${isKey ? '<em>(Key)</em>' : '<em>(Distractor)</em>'}</span>
                </div>
                ${expDetailsHtml}
                <div class="review-radio-list">
                    <label class="review-radio-option">
                        <input type="radio" name="explanation_accuracy_${opt.key}" value="Correct">
                        <span><strong>Correct:</strong> the explanation provided for the correctness or incorrectness of the option is accurate.</span>
                    </label>
                    <label class="review-radio-option">
                        <input type="radio" name="explanation_accuracy_${opt.key}" value="Incorrect">
                        <span><strong>Incorrect:</strong> the explanation provided for the correctness or incorrectness of the option is inaccurate.</span>
                    </label>
                </div>
            </div>
            `;
        }).join('');

        // 5. Radiograph evaluation, only for questions that have an assigned image
        const imageSrc = currentQuestionData.image
            ? currentQuestionData.image.split('/').map(encodeURIComponent).join('/')
            : '';
        const imageReviewHtml = imageSrc ? `
            <div class="review-step hidden" id="review-step-2">
                <h3 class="review-panel-heading">Step 2 of 2: Radiograph Evaluation</h3>
                <div class="review-block">
                    <p class="review-question-label">Look at the radiograph shown next to the question above. Does it fit the clinical scenario of the question?</p>
                    <div class="review-radio-list">
                        <label class="review-radio-option">
                            <input type="radio" name="image_fit" value="Fits">
                            <span><strong>Fits:</strong> the radiograph matches the case and the correct diagnosis.</span>
                        </label>
                        <label class="review-radio-option">
                            <input type="radio" name="image_fit" value="Partially fits">
                            <span><strong>Partially fits:</strong> some findings match, but others do not.</span>
                        </label>
                        <label class="review-radio-option">
                            <input type="radio" name="image_fit" value="Does not fit">
                            <span><strong>Does not fit:</strong> the radiograph does not match the case.</span>
                        </label>
                    </div>
                    <div class="hidden" id="image-comment-wrap">
                        <label for="image-comment-input" class="reason-label image-comment-label">Explain why the radiograph does not fit:</label>
                        <textarea id="image-comment-input" class="reason-textarea image-comment-input" rows="3"></textarea>
                    </div>
                </div>
                <button class="link-btn" type="button" id="back-to-step-1">← Back to Step 1</button>
            </div>
        ` : '';

        reviewFormContainerEl.innerHTML = `
            <div class="review-panel">
              <div class="review-step" id="review-step-1">
                <h3 class="review-panel-heading">${imageSrc ? 'Step 1 of 2: ' : ''}Question & Explanation Evaluation</h3>

                <!-- 1. Usefulness -->
                <div class="review-block">
                    <p class="review-question-label">1. How would you rate the usefulness of the question?</p>
                    <div class="review-radio-inline">
                        <label class="review-radio-option">
                            <input type="radio" name="q_usefulness" value="Appropriate">
                            <span><strong>Appropriate</strong></span>
                        </label>
                        <label class="review-radio-option">
                            <input type="radio" name="q_usefulness" value="Inappropriate">
                            <span><strong>Inappropriate</strong></span>
                        </label>
                    </div>
                    <div class="inappropriate-reason-wrap hidden" id="inappropriate-reason-wrap">
                        <label for="inappropriate-reason-input" class="reason-label">Please explain why this question is inappropriate:</label>
                        <textarea id="inappropriate-reason-input" class="reason-textarea" rows="3" placeholder="Enter explanation for why the question is inappropriate..."></textarea>
                    </div>
                </div>

                <!-- 2. Difficulty -->
                <div class="review-block">
                    <p class="review-question-label">2. How would you rate the difficulty of the question?</p>
                    <div class="review-radio-list">
                        <label class="review-radio-option">
                            <input type="radio" name="q_difficulty" value="Easy">
                            <span><strong>Easy:</strong> More than 70% of examinees would be expected to answer the question correctly</span>
                        </label>
                        <label class="review-radio-option">
                            <input type="radio" name="q_difficulty" value="Medium">
                            <span><strong>Medium:</strong> 30% to 70% of examinees would be expected to answer the question correctly</span>
                        </label>
                        <label class="review-radio-option">
                            <input type="radio" name="q_difficulty" value="Difficult">
                            <span><strong>Difficult:</strong> Less than 30% of examinees would be expected to answer the question correctly</span>
                        </label>
                    </div>
                </div>

                <!-- 3. Quality of MCQ Distractors (each distractor) -->
                <div class="review-block">
                    <p class="review-question-label">3. How would you rate the quality of the MCQ distractors? <span class="review-subnote">(Answer for each distractor)</span></p>
                    <div class="review-subitems-group">
                        ${distractorsHtml}
                    </div>
                </div>

                <!-- 4. Medical Accuracy of Explanations (each explanation) -->
                <div class="review-block">
                    <p class="review-question-label">4. How would you rate the medical accuracy of the explanations? <span class="review-subnote">(Answer for each explanation)</span></p>
                    <div class="review-subitems-group">
                        ${explanationsHtml}
                    </div>
                </div>
              </div>
                ${imageReviewHtml}
            </div>
        `;

        // Show the explanation box only when "Does not fit" is chosen
        const imageCommentWrapEl = document.getElementById('image-comment-wrap');
        reviewFormContainerEl.querySelectorAll('input[name="image_fit"]').forEach(radio => {
            radio.addEventListener('change', () => {
                if (imageCommentWrapEl) imageCommentWrapEl.classList.toggle('hidden', radio.value !== 'Does not fit');
            });
        });

        const backBtn = document.getElementById('back-to-step-1');
        if (backBtn) backBtn.addEventListener('click', () => showReviewStep(1));

        // Toggle explanation textarea when Appropriate / Inappropriate is selected
        const usefulnessRadios = reviewFormContainerEl.querySelectorAll('input[name="q_usefulness"]');
        const reasonWrapEl = document.getElementById('inappropriate-reason-wrap');
        usefulnessRadios.forEach(radio => {
            radio.addEventListener('change', () => {
                if (radio.value === 'Inappropriate' && radio.checked) {
                    reasonWrapEl.classList.remove('hidden');
                } else if (radio.value === 'Appropriate' && radio.checked) {
                    reasonWrapEl.classList.add('hidden');
                }
            });
        });
    }

    // Collect the optional review form before advancing.
    async function collectAndSubmitReview() {
        const usefulnessEl = reviewFormContainerEl.querySelector('input[name="q_usefulness"]:checked');
        const difficultyEl = reviewFormContainerEl.querySelector('input[name="q_difficulty"]:checked');
        const reasonInputEl = document.getElementById('inappropriate-reason-input');

        const distractors = currentNormalizedOptions.filter(opt => opt.key !== currentCorrectKey);
        const distractorRatings = {};
        distractors.forEach(opt => {
            const sel = reviewFormContainerEl.querySelector(`input[name="distractor_quality_${opt.key}"]:checked`);
            if (sel) {
                distractorRatings[opt.key] = sel.value;
            }
        });

        const explanationRatings = {};
        currentNormalizedOptions.forEach(opt => {
            const sel = reviewFormContainerEl.querySelector(`input[name="explanation_accuracy_${opt.key}"]:checked`);
            if (sel) {
                explanationRatings[opt.key] = sel.value;
            }
        });

        if (reviewValidationMsgEl) {
            reviewValidationMsgEl.classList.add('hidden');
        }

        const usefulness = usefulnessEl ? usefulnessEl.value : null;
        const ratedDifficulty = difficultyEl ? difficultyEl.value : null;
        const inappropriateExplanation = usefulness === 'Inappropriate' && reasonInputEl
            ? reasonInputEl.value.trim()
            : '';
        const hasImage = Boolean(currentQuestionData.image);
        const imageFitEl = reviewFormContainerEl.querySelector('input[name="image_fit"]:checked');
        const imageCommentEl = document.getElementById('image-comment-input');
        const imageFit = hasImage && imageFitEl ? imageFitEl.value : null;
        const imageComment = imageFit === 'Does not fit' && imageCommentEl ? imageCommentEl.value.trim() : '';
        const reviewCompleted = Boolean(
            (!hasImage || imageFit) &&
            usefulness &&
            ratedDifficulty &&
            Object.keys(distractorRatings).length === distractors.length &&
            Object.keys(explanationRatings).length === currentNormalizedOptions.length &&
            (usefulness !== 'Inappropriate' || inappropriateExplanation)
        );

        const reviewSubmittedTime = performance.now();
        const timeToReviewSec = answerSelectedTime
            ? Number(((reviewSubmittedTime - answerSelectedTime) / 1000).toFixed(2))
            : 0;
        const totalQuestionTimeSec = questionLoadedTime
            ? Number(((reviewSubmittedTime - questionLoadedTime) / 1000).toFixed(2))
            : Number((currentTimeToAnswerSec + timeToReviewSec).toFixed(2));

        const payload = {
            item_id: currentQuestionData.item_id,
            question_id: currentQuestionData.question_id,
            position_in_my_list: currentQuestionIndex,
            question_difficulty_label: currentQuestionData.difficulty || null,
            selected_option: currentSelectedKey,
            correct_option: currentCorrectKey,
            selected_option_text: currentNormalizedOptions.find(opt => opt.key === currentSelectedKey)?.text || null,
            correct_option_text: currentNormalizedOptions.find(opt => opt.key === currentCorrectKey)?.text || null,
            option_order: Object.fromEntries(currentNormalizedOptions.map(opt => [opt.key, opt.text])),
            answered_correctly: currentSelectedKey === currentCorrectKey,
            time_to_answer_seconds: currentTimeToAnswerSec,
            time_to_review_seconds: timeToReviewSec,
            total_question_time_seconds: totalQuestionTimeSec,
            review_completed: reviewCompleted,
            usefulness,
            inappropriate_explanation: inappropriateExplanation,
            rated_difficulty: ratedDifficulty,
            distractor_quality: distractorRatings,
            explanation_medical_accuracy: explanationRatings,
            image_reviewed: hasImage,
            image_fit: imageFit,
            image_comment: imageComment,
            time_to_image_review_seconds: hasImage && imageStepStartTime
                ? Number(((reviewSubmittedTime - imageStepStartTime) / 1000).toFixed(2))
                : null
        };

        // Save locally
        saveReviewLocally(payload);

        // Save to backend API
        try {
            const response = await fetch('/api/review', {
                method: 'POST',
                headers: authHeaders({ 'Content-Type': 'application/json' }),
                body: JSON.stringify(payload)
            });
            if (response.status === 401) {
                showLogin('Your session has ended. Please sign in again; your answer for this question was not saved.');
                return false;
            }
            if (!response.ok) {
                throw new Error(`Review API returned ${response.status}`);
            }
        } catch (err) {
            console.warn('Could not post review to server.', err);
            if (reviewValidationMsgEl) {
                reviewValidationMsgEl.textContent = 'Could not save this review. Check your connection and press the button again.';
                reviewValidationMsgEl.classList.remove('hidden');
            }
            return false;
        }

        if (myCases[currentQuestionIndex - 1]) {
            myCases[currentQuestionIndex - 1].reviewed = true;
        }
        return true;
    }

    // Next Question event
    nextBtnEl.addEventListener('click', async () => {
        if (currentQuestionData && currentQuestionData.image) {
            if (reviewStep === 1) {
                const missing = missingStep1Items();
                if (missing.length) { showValidation(missing); return; }
                showReviewStep(2);
                return;
            }
            const missing = missingStep2Items();
            if (missing.length) { showValidation(missing); return; }
        }
        const valid = await collectAndSubmitReview();
        if (!valid) return;

        if (currentQuestionData && currentQuestionIndex >= currentQuestionData.total_cases_in_db) {
            document.querySelector('.exam-dashboard').classList.add('hidden');
            quizCardEl.classList.add('hidden');
            completionScreenEl.classList.remove('hidden');
            document.getElementById('final-score').textContent = myCases.filter(c => c.reviewed).length;
            document.getElementById('total-questions').textContent = `/ ${myCases.length} reviewed`;
            clearInterval(timerInterval);
        } else {
            loadNextQuestion();
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    });

    // Restart event
    restartBtnEl.addEventListener('click', () => {
        initQuiz(0);
    });

    // ---------------- Sign-in ----------------
    const loginScreenEl = document.getElementById('login-screen');
    const loginFormEl = document.getElementById('login-form');
    const loginErrorEl = document.getElementById('login-error');
    const loginUsernameEl = document.getElementById('login-username');
    const loginCodeEl = document.getElementById('login-code');
    const userBarEl = document.getElementById('user-bar');
    const userNameEl = document.getElementById('user-name');
    const logoutBtnEl = document.getElementById('logout-btn');

    function showLogin(message) {
        authToken = null;
        reviewerName = null;
        storageRemove(TOKEN_KEY);
        if (timerInterval) clearInterval(timerInterval);
        document.querySelector('.exam-dashboard').classList.add('hidden');
        document.getElementById('quiz-container').classList.add('hidden');
        userBarEl.classList.add('hidden');
        loginScreenEl.classList.remove('hidden');
        loginCodeEl.value = '';
        if (message) {
            loginErrorEl.textContent = message;
            loginErrorEl.classList.remove('hidden');
        } else {
            loginErrorEl.classList.add('hidden');
        }
    }

    async function startSession(token) {
        authToken = token;
        const res = await fetch('/api/me/cases', { headers: authHeaders() });
        if (!res.ok) {
            showLogin(res.status === 401 ? '' : 'Could not load your questions. Please try again.');
            return;
        }
        const data = await res.json();
        reviewerName = data.username;
        myCases = data.cases || [];
        storageSet(TOKEN_KEY, token);
        userNameEl.textContent = data.display_name;
        userBarEl.classList.remove('hidden');
        loginScreenEl.classList.add('hidden');

        const firstOpen = myCases.findIndex(c => !c.reviewed);
        if (myCases.length === 0) {
            showLogin('No questions are assigned to this reviewer.');
        } else if (firstOpen === -1) {
            document.getElementById('quiz-container').classList.remove('hidden');
            quizCardEl.classList.add('hidden');
            completionScreenEl.classList.remove('hidden');
            document.getElementById('final-score').textContent = myCases.length;
            document.getElementById('total-questions').textContent = `/ ${myCases.length} reviewed`;
        } else {
            initQuiz(firstOpen);
        }
    }

    loginFormEl.addEventListener('submit', async (event) => {
        event.preventDefault();
        loginErrorEl.classList.add('hidden');
        try {
            const res = await fetch('/api/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username: loginUsernameEl.value, code: loginCodeEl.value })
            });
            const data = await res.json();
            if (!res.ok) {
                showLogin(data.detail || 'Sign-in failed');
                return;
            }
            await startSession(data.token);
        } catch (e) {
            showLogin('Could not reach the server. Please try again.');
        }
    });

    logoutBtnEl.addEventListener('click', () => showLogin());

    // Start: reuse a saved sign-in if there is one
    const savedToken = storageGet(TOKEN_KEY);
    if (savedToken) {
        startSession(savedToken);
    } else {
        showLogin();
    }
});
