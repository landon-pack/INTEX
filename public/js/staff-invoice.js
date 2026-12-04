// Handles invoice interactions in the browser while the server prepares the payroll data.
(() => {
    const forms = [...document.querySelectorAll('[data-invoice-adjustment]')];
    const initial = new Map(forms.map(form => [form, new URLSearchParams(new FormData(form)).toString()]));
    // Compares the current invoice form values with the values loaded at page open.
    const changed = form => new URLSearchParams(new FormData(form)).toString() !== initial.get(form);
    document.querySelector('[data-invoice-export]')?.addEventListener('click', event => {
        const unsaved = forms.find(changed);
        if (!unsaved) return;
        event.preventDefault();
        unsaved.closest('details').open = true;
        unsaved.querySelector('[name="extra_amount"]').focus();
        window.alert('Save your invoice changes before exporting to CSV.');
    });
    forms.forEach(form => form.addEventListener('submit', event => {
        if (forms.some(other => other !== form && changed(other)) &&
            !window.confirm('Saving this row reloads the invoice. Unsaved changes in other rows will be lost. Continue?')) {
            event.preventDefault();
        }
    }));
})();
