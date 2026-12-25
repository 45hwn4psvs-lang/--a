// ─── Sidebar width restore ────────────────────────────────────────────────────
(function () {
    var saved = localStorage.getItem('menuWidth');
    var sidebar = document.getElementById('sidebarPanel');
    if (saved && sidebar) sidebar.style.width = Number.parseInt(saved, 10) + 'px';
}());

// ─── Theme ───────────────────────────────────────────────────────────────────
function ChangeTheme(theme) {
    var isDark = theme === 'dark';
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('theme', theme);

    var navIcon = document.getElementById('themeNavIcon');
    if (navIcon) navIcon.className = isDark ? 'fas fa-sun' : 'fas fa-moon';

    var menuIcon = document.getElementById('themeMenuIcon');
    if (menuIcon) menuIcon.className = (isDark ? 'fas fa-sun' : 'fas fa-moon') + ' item-icon';

    var toggleSwitch = document.getElementById('themeToggleSwitch');
    if (toggleSwitch) toggleSwitch.classList.toggle('on', isDark);
}

// ─── Drawer ──────────────────────────────────────────────────────────────────
function openDrawer() {
    document.getElementById('drawer').classList.add('open');
    document.getElementById('drawerOverlay').classList.add('open');
    document.body.style.overflow = 'hidden';
}

function closeDrawer() {
    document.getElementById('drawer').classList.remove('open');
    document.getElementById('drawerOverlay').classList.remove('open');
    document.body.style.overflow = '';
}

// ─── Mobile search ───────────────────────────────────────────────────────────
// On small screens the navbar search field is hidden until the user taps the
// magnifier; then it takes over the whole bar and the Select2 dropdown opens.
function isMobileViewport() {
    return window.innerWidth < 768;
}

function openMobileSearch() {
    var navbar = document.querySelector('.navbar');
    if (!navbar) return;
    navbar.classList.add('search-open');
    $('#searchBox').select2('open');
}

function closeMobileSearch() {
    var navbar = document.querySelector('.navbar');
    if (!navbar?.classList.contains('search-open')) return;
    navbar.classList.remove('search-open');
    $('#searchBox').select2('close');
}

// ─── Dots menu ────────────────────────────────────────────────────────────────
function toggleDotsMenu() {
    var menu = document.getElementById('dotsMenu');
    var isOpen = menu.classList.toggle('open');
    if (!isOpen) closeAllSubmenus();
}

function closeDotsMenu() {
    var menu = document.getElementById('dotsMenu');
    if (menu) menu.classList.remove('open');
    closeAllSubmenus();
}

function closeAllSubmenus() {
    document.querySelectorAll('.dots-submenu').forEach(function (s) {
        s.classList.remove('open');
    });
}

// ─── Modals ──────────────────────────────────────────────────────────────────
function openModal(id) {
    closeDotsMenu();
    var modal = document.getElementById(id);
    if (modal) modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    if (id === 'shareModal') SetShareLinks();
    if (id === 'rateModal') SetRateValue();
}

function closeModal(id) {
    var modal = document.getElementById(id);
    if (modal) modal.classList.remove('open');
    // Only restore scroll if no other modal is open
    if (!document.querySelector('.modal-backdrop-custom.open')) {
        document.body.style.overflow = '';
    }
}

// ─── Cookie popup ────────────────────────────────────────────────────────────
function CloseCookiesPopup() {
    localStorage.setItem('cookies-popup', 'true');
    var banner = document.querySelector('.cookie-consent-banner');
    if (banner) banner.style.display = 'none';
}

// ─── Share links ─────────────────────────────────────────────────────────────
function SetShareLinks() {
    var currentUrl = location.href;
    var title = pageTitle + ' | ' + (document.getElementById('markdownTitle').textContent || '');

    var fb = document.querySelector('.btn-facebook');
    if (fb) fb.onclick = function () { window.open('https://www.facebook.com/sharer/sharer.php?u=' + encodeURIComponent(currentUrl), '_blank'); };

    var li = document.querySelector('.btn-linkedin');
    if (li) li.onclick = function () { window.open('https://www.linkedin.com/shareArticle?mini=true&url=' + encodeURIComponent(currentUrl) + '&title=' + encodeURIComponent(title) + '&source=' + location.hostname, '_blank'); };

    var tw = document.querySelector('.btn-x-twitter');
    if (tw) tw.onclick = function () { window.open('https://twitter.com/share?text=' + encodeURIComponent(title) + '&url=' + encodeURIComponent(currentUrl), '_blank'); };

    var em = document.querySelector('.btn-email');
    if (em) em.onclick = function () { location.href = 'mailto:?subject=' + encodeURIComponent(title); };

    var copyInput = document.getElementById('copytext');
    if (copyInput) copyInput.value = currentUrl;
}

// ─── Copy toast ──────────────────────────────────────────────────────────────
var copyToastTimer;
function showCopyToast() {
    var toast = document.getElementById('copyToast');
    if (!toast) return;
    toast.classList.add('show');
    clearTimeout(copyToastTimer);
    copyToastTimer = setTimeout(function () {
        toast.classList.remove('show');
    }, 2000);
}

// ─── Rating ──────────────────────────────────────────────────────────────────
function SetRateValue() {
    var star = localStorage.getItem(fileName);
    if (star) {
        $('#rateInput').val(star).rating('create');
    } else {
        $('#rateInput').val(0);
    }
}

function RateDocument() {
    var rate = $('#rateInput').val();
    $.ajax({
        url: rateUrl,
        data: { hash: folderHash, file: fileName, rate: rate },
        success: function () {
            localStorage.setItem(fileName, rate);
            closeModal('rateModal');
        }
    });
}

// ─── TOC ─────────────────────────────────────────────────────────────────────
function GenerateTOC() {
    jQuery.tableOfContents('#tocDropdownItems');
    var tocItems = document.getElementById('tocDropdownItems');
    var trigger = document.getElementById('tocMenuTrigger');
    if (trigger) {
        var hasItems = tocItems && tocItems.children.length > 0;
        trigger.disabled = !hasItems;
        trigger.classList.toggle('disabled', !hasItems);
    }
}

// ─── Mermaid ─────────────────────────────────────────────────────────────────
function GenerateMermaid() {
    if (document.querySelector('#markdownContent .mermaid')) {
        mermaid.run({ querySelector: '.mermaid' });
    }
}

// ─── Back to top ─────────────────────────────────────────────────────────────
// #markdownContent is the scroll container (the window itself never scrolls —
// html/body are overflow:hidden), so visibility is driven by its scrollTop.
var BACK_TO_TOP_THRESHOLD = 300;

function updateBackToTop() {
    var content = document.getElementById('markdownContent');
    var btn = document.getElementById('backToTopBtn');
    if (!content || !btn) return;
    btn.classList.toggle('show', content.scrollTop > BACK_TO_TOP_THRESHOLD);
}

function scrollContentToTop() {
    var content = document.getElementById('markdownContent');
    if (!content) return;
    var reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (typeof content.scrollTo === 'function') {
        content.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    } else {
        content.scrollTop = 0;
    }
}

function initBackToTop() {
    var content = document.getElementById('markdownContent');
    var btn = document.getElementById('backToTopBtn');
    if (!content || !btn) return;

    // Coalesce scroll events to one visibility check per frame.
    var ticking = false;
    content.addEventListener('scroll', function () {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(function () {
            updateBackToTop();
            ticking = false;
        });
    }, { passive: true });

    btn.addEventListener('click', scrollContentToTop);

    updateBackToTop();
}

// ─── Next / Previous ─────────────────────────────────────────────────────────
function SetNextPrevious(menuLink) {
    var hash = $(menuLink).attr('data-folder');
    var file = $(menuLink).attr('data-filename');

    // Walk every menu link in the sidebar in document order — this matches
    // the visual top-to-bottom order in the rendered menu.
    var $allLinks = $('#menu a.menuLink');
    var currentIdx = -1;
    $allLinks.each(function (i) {
        if ($(this).attr('data-folder') === hash &&
            $(this).attr('data-filename') === file) {
            currentIdx = i;
            return false;
        }
    });

    var $prev = currentIdx > 0 ? $allLinks.eq(currentIdx - 1) : $();
    var $next = currentIdx >= 0 && currentIdx < $allLinks.length - 1
        ? $allLinks.eq(currentIdx + 1) : $();

    var $prevBtn = $('#prevLink');
    var $nextBtn = $('#nextLink');

    if ($prev.length) {
        $prevBtn.attr('data-folder', $prev.attr('data-folder'));
        $prevBtn.attr('data-filename', $prev.attr('data-filename'));
        $prevBtn.css('visibility', '');
    } else {
        $prevBtn.removeAttr('data-folder').removeAttr('data-filename');
        $prevBtn.css('visibility', 'hidden');
    }

    if ($next.length) {
        $nextBtn.attr('data-folder', $next.attr('data-folder'));
        $nextBtn.attr('data-filename', $next.attr('data-filename'));
        $nextBtn.css('visibility', '');
    } else {
        $nextBtn.removeAttr('data-folder').removeAttr('data-filename');
        $nextBtn.css('visibility', 'hidden');
    }
}

// ─── Select2 result templates ─────────────────────────────────────────────────
function formatRepo(repo) {
    if (repo.loading) return repo.displayName;
    // Same URL shape the app pushes for every other navigation, language included.
    var link = virtualDir + '/view/' + repo.hashFolder + '/' + repo.filename + '/' + language;
    return $('<div class="search-result border-bottom">' +
        '<a class="searchLink" href="' + link + '" data-folder="' + repo.hashFolder + '" data-filename="' + repo.filename + '">' +
        '<h5 class="mb-0">' + repo.displayName + '</h5>' +
        (repo.path ? '<h6 class="mb-0">' + repo.path + '</h6>' : '') +
        '<span style="font-size:.9rem"> ' + repo.firstParagraph + '</span>' +
        '</a></div>');
}

function formatRepoSelection(repo) {
    return repo.displayName || repo.text;
}

// Selecting a result routes through the matching sidebar link so it takes the
// same AJAX path as every other navigation. Following the anchor instead would
// reload the document, and a document served from cache after a deploy still
// asks for the unversioned site.css/main.js it shipped with.
function openSearchResult(hash, filename) {
    var $menuLink = $('#menu a.menuLink[data-folder="' + hash + '"][data-filename="' + filename + '"]:first');
    if ($menuLink.length) {
        $menuLink.trigger('click');
        return;
    }
    // Not present in the sidebar tree: fall back to a real navigation.
    window.location.href = virtualDir + '/view/' + hash + '/' + filename + '/' + language;
}

// ─── Menu filter ─────────────────────────────────────────────────────────────
function filterMenu(menuSelector, searchText) {
    var text = (searchText || '').toLowerCase();
    $(menuSelector + ' a.menuLink').each(function (_, elem) {
        var $el = $(elem);
        var itemText = $el.find('span').first().text().toLowerCase();
        var show = !text || itemText.includes(text);
        if (show && text.length > 0) {
            $el.parents('li').each(function (_, li) {
                $(li).find('a.menuLink:first').show();
            });
        }
        $el.toggle(show);
    });
}

// ─── Splitter ────────────────────────────────────────────────────────────────
function initSplitter() {
    var splitter = document.getElementById('splitter');
    var sidebar = document.getElementById('sidebarPanel');
    if (!splitter || !sidebar) return;

    var dragging = false, startX, startW;

    splitter.addEventListener('pointerdown', function (e) {
        dragging = true;
        startX = e.clientX;
        startW = sidebar.offsetWidth;
        splitter.setPointerCapture(e.pointerId);
        splitter.classList.add('dragging');
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'col-resize';
    });

    splitter.addEventListener('pointermove', function (e) {
        if (!dragging) return;
        var newW = Math.max(160, Math.min(startW + e.clientX - startX, window.innerWidth * 0.6));
        sidebar.style.width = newW + 'px';
    });

    splitter.addEventListener('pointerup', function () {
        if (!dragging) return;
        dragging = false;
        splitter.classList.remove('dragging');
        document.body.style.userSelect = '';
        document.body.style.cursor = '';
        localStorage.setItem('menuWidth', sidebar.offsetWidth);
    });
}

// ─── Sidebar collapse ────────────────────────────────────────────────────────
function toggleSidebar() {
    var sidebar = document.getElementById('sidebarPanel');
    var icon = document.getElementById('expandMenuIcon');
    var hamburger = document.getElementById('navHamburger');
    var splitter = document.getElementById('splitter');

    var isCollapsed = sidebar.classList.toggle('collapsedMenu');

    if (icon) icon.className = isCollapsed ? 'fas fa-angles-right' : 'fas fa-angles-left';
    if (hamburger) hamburger.classList.toggle('desktop-visible', isCollapsed);
    if (splitter) splitter.style.visibility = isCollapsed ? 'hidden' : '';

    var expandTab = document.getElementById('sidebarExpandTab');
    if (expandTab) expandTab.classList.toggle('show', isCollapsed);
}

// ─── DOM Ready ────────────────────────────────────────────────────────────────
$(document).ready(function () {

    // Theme
    ChangeTheme(localStorage.getItem('theme') || 'light');

    // ClipboardJS
    var clipboard = new ClipboardJS('.buttonCopy');
    clipboard.on('success', function (e) {
        showCopyToast();
        e.clearSelection();
    });

    // Splitter
    initSplitter();

    // Back to top
    initBackToTop();

    // MetisMenu on sidebar and drawer
    $('#menu').metisMenu({ toggle: false });
    $('#drawerMenu').metisMenu({ toggle: false });

    // Star rating
    $('#rateInput').rating({ language: language });

    // ── Hamburger ──
    $('#navHamburger').click(function () {
        if (window.innerWidth < 768) {
            openDrawer();
        } else {
            // Re-expand sidebar when collapsed on desktop
            var sidebar = document.getElementById('sidebarPanel');
            if (sidebar?.classList.contains('collapsedMenu')) {
                toggleSidebar();
            }
        }
    });

    // ── Sidebar collapse ──
    $('#expandMenu').click(function (e) {
        e.preventDefault();
        toggleSidebar();
    });

    // ── Floating expand tab (re-opens collapsed sidebar) ──
    $('#sidebarExpandTab').click(function (e) {
        e.preventDefault();
        toggleSidebar();
    });

    // ── Drawer ──
    $('#drawerClose').click(closeDrawer);
    $('#drawerOverlay').click(closeDrawer);

    // ── Dots menu ──
    $('#dotsBtn').click(function (e) {
        e.stopPropagation();
        toggleDotsMenu();
    });

    $(document).click(function (e) {
        if (!$(e.target).closest('#dotsMenu, #dotsBtn').length) {
            closeDotsMenu();
        }
    });

    // ── Submenus ──
    $('#langMenuTrigger').click(function (e) {
        e.stopPropagation();
        var langSub = document.getElementById('langSubmenu');
        var isOpen = langSub.classList.toggle('open');
        if (isOpen) document.getElementById('tocSubmenu').classList.remove('open');
    });

    $('#tocMenuTrigger').click(function (e) {
        e.stopPropagation();
        var tocSub = document.getElementById('tocSubmenu');
        var isOpen = tocSub.classList.toggle('open');
        if (isOpen) {
            var langSub = document.getElementById('langSubmenu');
            if (langSub) langSub.classList.remove('open');
        }
    });

    $(document).on('click', '#tocDropdownItems a', function () {
        closeDotsMenu();
    });

    // ── Theme toggles ──
    $('#themeToggleSwitch').click(function () {
        ChangeTheme(localStorage.getItem('theme') === 'dark' ? 'light' : 'dark');
    });

    $('#themeNavBtn').click(function () {
        ChangeTheme(localStorage.getItem('theme') === 'dark' ? 'light' : 'dark');
    });

    // ── Share / Rate modals ──
    $('#shareMenuBtn').click(function () { openModal('shareModal'); });
    $('#rateMenuBtn').click(function () { openModal('rateModal'); });

    $('#shareModalClose, #shareModalCloseFooter').click(function () { closeModal('shareModal'); });
    $('#rateModalClose, #rateModalClose2').click(function () { closeModal('rateModal'); });

    // Close modal when clicking the backdrop
    $('.modal-backdrop-custom').click(function (e) {
        if (e.target === this) closeModal($(this).attr('id'));
    });

    // ── Menu link clicks (sidebar + drawer, delegated) ──
    var contentRequest;

    $(document).on('click', 'a.menuLink', function (e) {
        e.preventDefault();
        var $link = $(this);
        var hash = $link.data('folder');
        var page = $link.data('filename');
        var title = $link.find('span').first().text().trim() || $link.text().trim();

        closeDrawer();

        if (contentRequest && contentRequest.readyState !== 4) {
            contentRequest.abort();
        }

        contentRequest = $.ajax({
            url: contentUrl,
            data: { hash: hash, file: page },
            success: function (data) {
                window.folderHash = hash;
                window.fileName = page;
                window.history.pushState({ hash: hash, file: page }, pageTitle + ' | ' + page,
                    virtualDir + '/view/' + hash + '/' + page + '/' + language);

                $('#markdownContent').html(data);
                $('#markdownTitle').text(title);
                document.title = title;

                // Fix relative image URLs
                $('#markdownContent img').attr('src', function (i, h) {
                    if (!h || h.includes('http')) return h;
                    return h + (h.includes('?') ? '&hash=' + folderHash : '?hash=' + folderHash);
                });

                // Update language switcher links with current page context
                $('#langSubmenu a').attr('href', function (i, h) {
                    var link = h;
                    if (link.includes('&')) link = link.substring(0, link.indexOf('&'));
                    return link + '&hash=' + folderHash + '&page=' + page;
                });

                // Update selected state in both sidebar and drawer
                $('a.menuLink').removeClass('selectedMenuItem');
                $('a.menuLink[data-folder="' + hash + '"][data-filename="' + page + '"]').addClass('selectedMenuItem');

                GenerateTOC();
                GenerateMermaid();
                // New content changes the scroll height; re-evaluate visibility.
                updateBackToTop();
            }
        });

        SetNextPrevious(this);

        $('#exportOnlyBtn').attr('href', exportUrl + '?hash=' + hash + '&file=' + page);
        $('#exportAllBtn').attr('href', exportUrl + '?hash=' + hash + '&all=true&file=' + page);
    });

    // ── Select2 search ──
    $('#searchBox').select2({
        language: {
            inputTooShort: function () { return searchMinLengthText; },
            noResults: function () { return searchNoResultsText; }
        },
        ajax: {
            url: searchUrl,
            dataType: 'json',
            delay: 500,
            data: function (params) {
                return { search: params.term, page: params.page || 1 };
            },
            processResults: function (data) {
                return { results: data.results, pagination: data.pagination };
            },
            cache: true
        },
        placeholder: searchPlaceholder,
        minimumInputLength: 2,
        templateResult: formatRepo,
        templateSelection: formatRepoSelection
    });

    $('#searchBox').on('select2:open', function () {
        $('.select2-search__field')[0].focus();
    });

    // Results carry no id, so Select2 marks them unselectable and never fires
    // select2:select - the anchor is what actually drives navigation. Keep it a
    // real link for ctrl-click and "copy link address", but handle a plain
    // click ourselves and close the dropdown Select2 would otherwise leave open.
    $(document).on('click', 'a.searchLink', function (e) {
        if (e.ctrlKey || e.metaKey || e.shiftKey) return;
        e.preventDefault();
        $('#searchBox').select2('close');
        openSearchResult($(this).data('folder'), $(this).data('filename'));
    });

    // ── Mobile search toggle ──
    $('#searchNavBtn').click(openMobileSearch);
    $('#searchBackBtn').click(closeMobileSearch);

    // Tapping outside the results (or Esc) closes the dropdown; leave search
    // mode too so the navbar doesn't stay stuck on an empty field.
    $('#searchBox').on('select2:close', function () {
        if (isMobileViewport()) closeMobileSearch();
    });

    // In search mode the real input is in the dropdown below; a stray tap on
    // the navbar box would make Select2 toggle closed. Swallow the mousedown
    // in the capture phase so it reaches neither Select2's toggle handler nor
    // its outside-click handler on body.
    var searchField = document.querySelector('.has-search-field');
    if (searchField) {
        searchField.addEventListener('mousedown', function (e) {
            var navbar = document.querySelector('.navbar');
            if (isMobileViewport() && navbar?.classList.contains('search-open')) {
                e.preventDefault();
                e.stopPropagation();
            }
        }, true);
    }

    // Rotating a tablet past the breakpoint: the field is always visible on
    // desktop, so drop the mobile-only state.
    $(window).on('resize', function () {
        if (!isMobileViewport()) closeMobileSearch();
    });

    // ── Sidebar menu filter ──
    $('#searchMenuInput').on('keyup', function () {
        filterMenu('#menu', $(this).val());
    });

    // ── Drawer menu filter ──
    $('#searchMenuInputDrawer').on('keyup', function () {
        filterMenu('#drawerMenu', $(this).val());
    });

    // ── Prev / Next buttons ──
    $('#prevLink, #nextLink').click(function (e) {
        e.preventDefault();
        var hash = $(this).attr('data-folder');
        var page = $(this).attr('data-filename');
        if (hash && page) {
            $('#menu a.menuLink[data-folder="' + hash + '"][data-filename="' + page + '"]:first').trigger('click');
        }
    });

    // ── Cookie banner ──
    if (!localStorage.getItem('cookies-popup')) {
        var banner = document.querySelector('.cookie-consent-banner');
        if (banner) banner.style.display = '';
    }

    // ── Initial page load ──
    setTimeout(function () {
        $('a.menuLink[data-folder="' + folderHash + '"][data-filename="' + fileName + '"]:first').trigger('click');
    }, 5);
});
