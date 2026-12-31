import { useAuthStore } from '@/stores/auth'
import { registerDirtyTracker } from '@/utils/dirtyTracker'

// Данные принадлежат конкретному экземпляру формы, включая незаконченный
// импорт. Обновление токена в том же сеансе не закрывает форму.
export default {
  data() {
    return { pendingFileCount: 0, deferBuffer: { files: [] }, formClosed: false, initialHeader: null }
  },
  computed: {
    applicationSession() {
      const auth = useAuthStore()
      const user = auth.userPayload
      return JSON.stringify([!!auth.token, user?.sid, user?.session_user_id, user?.user_id, user?.impersonated_by, auth.impersonation?.id])
    },
    applicationHeader() {
      return [this.organization, this.organizationId, this.company, this.companyId, this.responsiblePerson, this.phoneNumber]
    },
    hasUnsavedApplication() {
      if (this.formClosed || this.showSuccessModal) return false
      return !!(this.message || this.pendingFileCount || this.applicationFileIds.length ||
        this.readers.length || this.attachments.some(row => !row.__onboardingDemo) ||
        this.initialHeader?.some((value, i) => value !== this.applicationHeader[i]))
    },
  },
  watch: {
    applicationSession: {
      flush: 'sync',
      handler() { this.closeApplicationForm() },
    },
  },
  mounted() {
    this.initialHeader = this.applicationHeader
    this._stopApplicationGuard = registerDirtyTracker({
      isDirty: () => this.hasUnsavedApplication,
      getChanges: () => ['Неподанная заявка и выбранные файлы'],
      discardOnly: true,
    })
    window.addEventListener('pagehide', this.closeApplicationForm)
    window.addEventListener('pageshow', this.reopenEmptyForm)
  },
  beforeUnmount() {
    this._stopApplicationGuard?.()
    window.removeEventListener('pagehide', this.closeApplicationForm)
    window.removeEventListener('pageshow', this.reopenEmptyForm)
    this.formClosed = true
    this.restoreSeq++
    this.attachmentSelectSeq++
  },
  methods: {
    reopenEmptyForm(event) {
      // При возврате из кэша браузер может восстановить весь экземпляр Vue.
      if (event.persisted && this.formClosed) window.location.reload()
    },
    closeApplicationForm() {
      if (this.formClosed) return
      this.formClosed = true
      this.restoreSeq++
      this.attachmentSelectSeq++
      this.$refs.filesUpload?.reset?.()
      Object.assign(this, {
        applicationFileIds: [], pendingFileCount: 0, deferBuffer: { files: [] }, attachments: [], selectedAttachment: null,
        vehiclesByAttachment: {}, employeesByAttachment: {}, itemsByAttachment: {},
        attachmentDatesByAttachment: {}, customFieldsByAttachment: {}, initialHeader: null,
        organization: '', organizationId: null, company: '', companyId: null, message: '',
        phoneNumber: '', responsiblePerson: '', currentApplicationData: {}, defaultApprovers: [],
        newVehiclesToBind: [], newEmployeesToBind: [], readers: [], applicationUnloadPlaces: [], unloadPlacesCleared: false,
        importResult: null, importMode: false, showDuplicateConflict: false, showSuccessModal: false,
        createdApplicationNumber: '', showBindingModal: false, pendingDuplicate: null, consentGiven: false, createdAttachmentsData: [],
      })
    },
  },
}
