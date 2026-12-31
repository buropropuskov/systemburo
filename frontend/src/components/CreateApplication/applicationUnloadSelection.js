// Места едины для автомобилей и ТМЦ. Снятый вручную выбор отличается от начального пустого.
export const unloadSelectionMethods = {
    // Единый обработчик изменения мест разгрузки заявки (#706): источник -
    // форма авто или форма ТМЦ. Пишем app-level выбор и раскатываем его во все
    // машины cars-вложений, чтобы дедуп-union на бэке совпал с выбором.
    onApplicationUnloadPlacesChange(placeIds) {
        this.applicationUnloadPlaces = Array.isArray(placeIds) ? [...placeIds] : [];
        this.unloadPlacesCleared = Array.isArray(placeIds) && !placeIds.length;
        this.syncUnloadPlacesToCars();
    },

    syncUnloadPlacesToCars() {
        const ids = this.applicationUnloadPlaces;
        const formatted = this.formatUnloadPlacesDisplay(ids);
        this.attachments.forEach(attachment => {
            if (attachment.attachment_type !== 'cars') return;
            const vehicles = this.vehiclesByAttachment[this.attachmentKey(attachment)];
            if (!vehicles) return;
            vehicles.forEach(vehicle => {
                vehicle.unloadPlaces = [...ids];
                vehicle.unloadingPlace = formatted;
            });
        });
    },

    formatUnloadPlacesDisplay(ids) {
        if (!ids || ids.length === 0) return '';
        const names = ids
            .map(id => {
                const place = this.allUnloadingPlaces.find(p => p.id === id);
                return place ? place.name : '';
            })
            .filter(Boolean);
        if (names.length === 0) return '';
        return names.length > 1 ? `${names[0]} и др.` : names[0];
    },
};
