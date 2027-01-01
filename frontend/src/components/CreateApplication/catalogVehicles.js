import { findDuplicateVehicle, vehicleLabel } from '@/utils/applicationDuplicates';
import { hasByFactVehicle, isByFactVehicle } from '@/utils/byFactVehicle';

// Пока открыт каталог, выбор мог устареть. Обычные номера сравниваем в одном
// вложении, а лимит «По факту» учитывает всю заявку и уже принятые строки пачки.
export function filterCatalogVehicles(vehicles, existingVehicles, byFactScope) {
    const list = [...existingVehicles];
    const toAdd = [];
    const skipped = [];
    let byFactTaken = hasByFactVehicle(byFactScope ?? existingVehicles);
    let byFactSkipped = false;

    for (const vehicle of vehicles) {
        if (findDuplicateVehicle(list, vehicle)) {
            skipped.push(vehicleLabel(vehicle));
            continue;
        }
        if (isByFactVehicle(vehicle)) {
            if (byFactTaken) {
                byFactSkipped = true;
                continue;
            }
            byFactTaken = true;
        }
        list.push(vehicle);
        toAdd.push(vehicle);
    }
    return { toAdd, skipped, byFactSkipped };
}
