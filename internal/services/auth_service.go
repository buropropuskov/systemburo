package services

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"systemburo/internal/apperr"
	"systemburo/internal/models"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"github.com/labstack/echo/v5"
	"golang.org/x/crypto/argon2"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	_ "crypto/rand"
	goargon2 "golang.org/x/crypto/argon2"
)

// RequestMeta - метаданные HTTP-запроса, пробрасываемые в auth-операции.
// IP и User-Agent нужны и для audit log (AuthEvent), и для binding на refresh
// токен. nil допустим (обратная совместимость / тесты без meta).
type RequestMeta struct {
	IPAddress  string
	UserAgent  string
	BrowserKey string `json:"-"`
}

// AuthService defines the auth business logic interface.
// Создание пользователей идёт через UserService.Create (POST /users, admin-only).
// Публичная регистрация (POST /register) не поддерживается - см. удалённый Register handler.
type AuthService interface {
	Login(ctx context.Context, req models.LoginRequest, meta *RequestMeta) (*models.LoginResponse, error)
	RefreshToken(ctx context.Context, req models.RefreshTokenRequest, meta *RequestMeta) (*models.TokenPairResponse, error)
	Logout(ctx context.Context, username string, req models.LogoutRequest, meta *RequestMeta) error
	LogoutAll(ctx context.Context, username string) (int, error)
	GetUserData(ctx context.Context, username string) (*models.UserDataResponse, error)
	GetCurrentUser(ctx context.Context, username string) (*models.CurrentUserResponse, error)
	GetUserTypes(ctx context.Context) ([]models.UserType, error)
	ResetLoginLockout(ctx context.Context, username string, actorUserID int) (bool, error)
}

// Claims is the JWT claims structure matching the Rust backend.
// is_super_admin кладётся в access-токен чтобы middleware мог проверить
// без дополнительного запроса в БД на каждый запрос (#231).
type Claims struct {
	TokenVersion  int    `json:"token_version,omitempty"`
	SessionID     string `json:"sid,omitempty"`
	SessionUserID int    `json:"session_user_id,omitempty"`
	UserID        int    `json:"user_id"`
	TypeID        int    `json:"type_id"`
	IsSuperAdmin  bool   `json:"is_super_admin"`
	// ImpersonatedBy - идентификатор администратора, открывшего сеанс «войти как
	// пользователь» (#1912). У маркеров обычного входа поле пустое и, благодаря
	// omitempty, вовсе не попадает в полезную нагрузку: их вид и разбор не меняются.
	// Заполнено только у маркеров, выданных ImpersonationService.
	ImpersonatedBy *int `json:"impersonated_by,omitempty"`
	jwt.RegisteredClaims
}

type authService struct {
	requireLoginCode    bool
	loginCodeMail       MailSender
	db                  *gorm.DB
	jwtSecret           []byte
	jwtRefreshSecret    []byte
	accessTTL           time.Duration
	refreshTTL          time.Duration
	loginGuard          *loginGuard
	notificationService NotificationService
}

// AuthServiceOption конфигурирует authService при создании.
type AuthServiceOption func(*authService)

// WithAuthNotifications подключает уведомление владельца учётки о переходе в
// блокировку входа (#1748 S3). Опционально, nil-safe: без неё уведомление просто
// не создаётся (тесты, offline) - сама блокировка от этого не зависит.
func WithAuthNotifications(ns NotificationService) AuthServiceOption {
	return func(s *authService) { s.notificationService = ns }
}

// NewAuthService создаёт сервис аутентификации с JWT-секретами и TTL токенов.
// accessTTL — время жизни access-токена (короткое, например 15m).
// refreshTTL — время жизни refresh-токена (длинное, например 168h = 7d).
func NewAuthService(db *gorm.DB, jwtSecret, jwtRefreshSecret string, accessTTL, refreshTTL time.Duration, opts ...AuthServiceOption) AuthService {
	s := &authService{
		db:               db,
		jwtSecret:        []byte(jwtSecret),
		jwtRefreshSecret: []byte(jwtRefreshSecret),
		accessTTL:        accessTTL,
		refreshTTL:       refreshTTL,
		// Единый per-IP счётчик попыток входа: одинаков для существующих и
		// несуществующих логинов (счётчик показывается всегда, не палит существование).
		loginGuard: newLoginGuard(maxFailedLoginsBeforeLock, loginFailureWindow, accountLockDuration),
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

// intPtrOrNil возвращает указатель на v или nil если v <= 0.
// Используется для FK-полей (organization_id, company_id) где 0 = "не привязан",
// а в БД FK constraint требует либо NULL либо существующий id.
func intPtrOrNil(v int) *int {
	if v <= 0 {
		return nil
	}
	return &v
}

// --- Password Hashing (Argon2id, compatible with Rust argon2 crate) ---

// HashPassword - публичная точка хеширования для кода вне пакета: сидов,
// вспомогательных команд и тестовых помощников. До неё каждый из них нёс
// собственную копию параметров Argon2id, и правка параметров здесь молча
// оставляла бы тех троих со старыми - тестовые учётные записи переставали бы
// логиниться, а причина была бы неочевидна.
func HashPassword(password string) string {
	return hashPassword(password)
}

func hashPassword(password string) string {
	var hash string
	withArgon2Slot(func() {
		ctx := context.WithValue(context.Background(), passwordSlotKey{}, true)
		var err error
		hash, err = hashPasswordContext(ctx, password)
		if err != nil {
			panic(err)
		}
	})
	return hash
}

func verifyPassword(phcHash, password string) (bool, error) {
	return verifyPasswordContext(context.Background(), phcHash, password)
}

func hashPasswordContext(ctx context.Context, password string) (string, error) {
	if err := ctx.Err(); err != nil {
		return "", err
	}
	salt := generateSalt()
	// Argon2id with default params matching Rust argon2 0.5.3 defaults:
	// m=19456 (19 MiB), t=2, p=1
	var hash []byte
	if err := withArgon2SlotContext(ctx, func() {
		hash = argon2.IDKey([]byte(password), salt, 2, 19456, 1, 32)
	}); err != nil {
		return "", err
	}
	// PHC format: $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>
	saltB64 := base64RawEncode(salt)
	hashB64 := base64RawEncode(hash)
	return fmt.Sprintf("$argon2id$v=%d$m=19456,t=2,p=1$%s$%s", goargon2.Version, saltB64, hashB64), nil
}

// verifyPasswordContext сравнивает пароль с сохранённым PHC-хешем. Ошибки разбора
// PHC и отмена context отличаются от несовпадения пароля: ни одна из них не должна
// увеличивать счётчик неудачных попыток или лестницу блокировки (#2017).
func verifyPasswordContext(ctx context.Context, phcHash, password string) (bool, error) {
	if err := ctx.Err(); err != nil {
		return false, err
	}
	// Parse PHC format
	salt, expectedHash, params, err := parsePHC(phcHash)
	if err != nil {
		return false, err
	}
	var computed []byte
	if err := withArgon2SlotContext(ctx, func() {
		computed = argon2.IDKey([]byte(password), salt, params.time, params.memory, params.threads, uint32(len(expectedHash)))
	}); err != nil {
		return false, err
	}
	return subtleCompare(computed, expectedHash), nil
}

// --- JWT ---

func (s *authService) createAccessToken(username string, userID int, typeID int, isSuperAdmin bool, familyID string) (string, error) {
	claims := Claims{
		TokenVersion:  AccessTokenVersion,
		SessionID:     familyID,
		SessionUserID: userID,
		UserID:        userID,
		TypeID:        typeID,
		IsSuperAdmin:  isSuperAdmin,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   username,
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(s.accessTTL)),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(s.jwtSecret)
}

func (s *authService) createRefreshJWT(username string) (string, error) {
	// JTI (JWT ID) делает каждый refresh-JWT уникальным, даже если выдан
	// в ту же секунду. Без него refresh-токены с одинаковым subject+exp
	// генерируют идентичные JWT -> идентичный hash -> конфликт в uniqueIndex.
	claims := Claims{
		TypeID: 0,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   username,
			ID:        uuid.NewString(),
			ExpiresAt: jwt.NewNumericDate(time.Now().Add(s.refreshTTL)),
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(s.jwtRefreshSecret)
}

func (s *authService) decodeRefreshToken(tokenString string) (*Claims, error) {
	return DecodeRefreshToken(tokenString, s.jwtRefreshSecret)
}

// hashRefreshToken produces "sha256:<hex>" matching Rust backend format.
func hashRefreshToken(token string) string {
	h := sha256.Sum256([]byte(token))
	return "sha256:" + hex.EncodeToString(h[:])
}

// --- Service Methods ---

// Пороги lockout-а учётки по количеству неверных попыток. Защита от distributed
// brute-force когда атакующие идут с разных IP (IP-лимитер их не ловит, т.к.
// счётчик per-IP, но счётчик per-username общий и копится от всех источников).
// 5 попыток в пределах loginFailureWindow -> блокировка по лестнице ниже.
const (
	maxFailedLoginsBeforeLock = 5
	// accountLockDuration - первая ступень лестницы. Ею же живёт per-IP гвард:
	// его длительность плоская, чтобы офис за общим адресом не улетал на час.
	accountLockDuration = 1 * time.Minute
	// lockoutLevelDecay - сколько учётка должна прожить без неудачных попыток,
	// чтобы лестница вернулась на первую ступень. Без затухания единственная
	// блокировка полгода назад встречала бы человека сразу часом.
	lockoutLevelDecay = 24 * time.Hour
	// refreshReuseGraceWindow: окно, в течение которого только что отозванный
	// refresh-токен НЕ считается reuse-атакой. Защита от ложного срабатывания
	// при параллельных refresh из двух табов (общий cookie). Внутри окна -
	// 401 "retry" без family kill, после - полноценный reuse detection.
	// 10s выбрано как компромисс: легитимные race-условия проходят, окно
	// для атакующего минимальное (Auth0 дефолт 0-30s).
	refreshReuseGraceWindow = 10 * time.Second
)

// lockoutSteps - во сколько раз каждая следующая блокировка длиннее первой.
// При базе в минуту это 1, 5, 15, 30 и 60 минут. Каждые maxFailedLoginsBeforeLock
// неудач поднимают ступень; после последней лестница упирается в час и дальше не
// растёт. Ступень обнуляется успешным входом, сбросом из админки и сутками без
// неудачных попыток (lockoutLevelDecay).
//
// Хранятся именно множители, а не готовые длительности: по этой же лестнице живёт
// счётчик пары «адрес + логин» в loginGuard, у которого своя база (в тестах
// короткая). Общая форма лестницы гарантирует, что сроки для существующего и
// выдуманного логина совпадают.
var lockoutSteps = []int{1, 5, 15, 30, 60}

// stepDuration - длительность ступени level от базового шага base.
func stepDuration(base time.Duration, level int) time.Duration {
	if level < 0 {
		level = 0
	}
	if level >= len(lockoutSteps) {
		level = len(lockoutSteps) - 1
	}
	return base * time.Duration(lockoutSteps[level])
}

// lockoutDuration возвращает длительность блокировки учётной записи для ступени
// level (0 - первая блокировка).
func lockoutDuration(level int) time.Duration {
	return stepDuration(accountLockDuration, level)
}

// lockoutError - единый ответ на любую блокировку входа. Текст ОДИН для адреса и
// для учётной записи: разные формулировки сообщали бы перебирающему, существует
// ли логин, - блокировка учётки бывает только у существующего.
func (s *authService) lockoutError(seconds int) error {
	return apperr.TooManyRequests(
		fmt.Sprintf("Слишком много попыток. Вход заблокирован на %d секунд.", seconds)).
		WithHeader("Retry-After", strconv.Itoa(seconds))
}

// accountLockSeconds - остаток блокировки учётной записи в секундах (0, если
// логина нет или он не заперт). Отдельный лёгкий запрос по индексу: полную
// запись на этом пути читать незачем, а пароль здесь не проверяется вовсе.
func (s *authService) accountLockSeconds(ctx context.Context, username string) int {
	var lockedUntil *time.Time
	if err := s.db.WithContext(ctx).Table("users").Select("locked_until").
		Where("username = ?", username).Scan(&lockedUntil).Error; err != nil {
		// Решение об отказе принято счётчиком в памяти и от этого запроса не
		// зависит, поэтому вход не роняем. Но молчать нельзя: без остатка по
		// учётке ответ пообещает вход раньше, чем он откроется.
		slog.Warn("не удалось прочитать остаток блокировки учётной записи", "username", username, "error", err)
		return 0
	}
	if lockedUntil == nil || !lockedUntil.After(time.Now().UTC()) {
		return 0
	}
	return secondsUntil(*lockedUntil)
}

// loginFailureResponse формирует ответ на неудачную попытку входа: 401 с остатком
// попыток ("Осталось попыток: N") либо, если попытка исчерпала лимит, сразу 429 с
// таймером блокировки (без промежуточного "осталось 0").
//
// accountLockedUntil - момент, до которого заблокирована сама учётка (nil, если
// эта попытка её не заперла). Таймер берётся БОЛЬШИЙ из двух: у слоёв разные
// длительности (у адреса плоская минута, у учётки лестница), и показать меньший
// значит пообещать вход раньше, чем он откроется.
func (s *authService) loginFailureResponse(lease *loginGuardLease, username string, accountLockedUntil *time.Time) error {
	remaining, blockedSec, _ := s.loginGuard.recordFailure(lease, username)
	if accountLockedUntil != nil {
		if sec := secondsUntil(*accountLockedUntil); sec > blockedSec {
			blockedSec = sec
		}
	}
	if blockedSec > 0 {
		return s.lockoutError(blockedSec)
	}
	return apperr.Unauthorized("Неверный логин или пароль").
		WithHeader("X-Auth-Attempts-Remaining", strconv.Itoa(remaining))
}

// loginUnavailable - ответ на СБОЙ входа, а не на неверные учётные данные:
// недоступная база, исчерпанный пул соединений, таймаут запроса. От обычного
// отказа отличается тремя вещами.
//
// Наружу уходит 500, а не 401: дело не в пароле, и повторять подбор бессмысленно.
// 503 тут занят - его отдаёт режим технических работ, и фронт по нему уводит на
// страницу техработ, где сам же читает окно работ из базы, которой сейчас нет.
// Для 500 на /login у клиента исключение из редиректа на страницу ошибки: форма
// входа показывает текст сама.
//
// Счётчик блокировки НЕ трогается (loginFailureResponse тут не зовётся): иначе
// после аварии люди сидели бы заперты за то, чего не делали.
//
// Причина пишется и в журнал событий, и в системный лог. Журнал живёт в той же
// базе и при полной аварии не сохранится - системный лог её переживает.
func (s *authService) loginUnavailable(ctx context.Context, username string, meta *RequestMeta, stage string, cause error) error {
	slog.Error("вход не выполнен из-за ошибки обращения к базе", "stage", stage, "username", username, "error", cause)
	s.recordAuthEvent(ctx, nil, username, models.AuthEventLoginError, false, meta,
		fmt.Sprintf("%s: %v", stage, cause))
	return apperr.Internal("Вход временно недоступен из-за ошибки на сервере. Повторите попытку позже.", cause)
}

// loginBadHash - ответ на ПОВРЕЖДЁННУЮ запись пароля конкретной учётной записи:
// строка в users.password не разбирается как Argon2id PHC (обрезана, обнулена,
// записана другим алгоритмом). От loginUnavailable отличается причиной и
// адресатом починки: дело не в недоступности базы (та отвечает исправно), а в
// дефекте ОДНОЙ записи - чинить нужно именно её (обычно принудительным сбросом
// пароля), поэтому у события собственный тип (#2017).
//
// Счётчик блокировки НЕ трогается по той же причине, что и при аварии базы:
// человек мог ввести верный пароль, наказывать его за чужой дефект данных нельзя.
func (s *authService) loginBadHash(ctx context.Context, username string, meta *RequestMeta, cause error) error {
	slog.Error("вход не выполнен: повреждена запись пароля в базе", "username", username, "error", cause)
	s.recordAuthEvent(ctx, nil, username, models.AuthEventLoginBadHash, false, meta,
		fmt.Sprintf("password hash unreadable: %v", cause))
	return apperr.Internal("Вход невозможен из-за ошибки на сервере. Обратитесь к администратору.", cause)
}

// Login выполняет аутентификацию пользователя и возвращает пару токенов.
func (s *authService) Login(ctx context.Context, req models.LoginRequest, meta *RequestMeta) (*models.LoginResponse, error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if !validLoginCodeRequest(req, s.requireLoginCode) {
		return nil, apperr.Validation("Начните вход заново и введите шесть цифр из письма.")
	}
	ip := ""
	if meta != nil {
		ip = meta.IPAddress
	}

	// Счётчик в памяти уже запер адрес или пару «адрес + логин» - сразу таймер,
	// без проверки пароля. Он работает одинаково для существующих и несуществующих
	// логинов, поэтому и сроки для них совпадают. Учётка при этом может быть заперта
	// дольше (её лестница копит неудачи со всех адресов), поэтому берём больший
	// срок: меньший обещал бы вход раньше, чем он откроется.
	if sec, blocked := s.loginGuard.blockedSeconds(ip, req.Username); blocked {
		if accSec := s.accountLockSeconds(ctx, req.Username); accSec > sec {
			sec = accSec
		}
		s.recordAuthEvent(ctx, nil, req.Username, models.AuthEventLoginLocked, false, meta,
			fmt.Sprintf("ip locked for %ds", sec))
		return nil, s.lockoutError(sec)
	}

	guardLease, err := s.loginGuard.reserve(ip)
	if err != nil {
		return nil, err
	}
	defer guardLease.release()

	ctx, release, err := admitPasswordOperation(ctx)
	if err != nil {
		return nil, err
	}
	defer release()

	var user models.User
	err = s.db.WithContext(ctx).
		Preload("Organization").
		Preload("Company").
		Preload("UserType").
		Where("username = ?", req.Username).
		First(&user).Error
	if err != nil {
		// Ошибка запроса - это не только отсутствующая строка: недоступная база,
		// исчерпанный пул, таймаут, сбой преднагрузки связанных сущностей. Считать
		// их «логина нет» значит врать в журнале и наказывать человека за аварию.
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, s.loginUnavailable(ctx, req.Username, meta, "user lookup", err)
		}
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// The outer login admission already owns the password slot. Reuse its
		// context through the normal verifier; do not acquire a second slot or
		// skip ordinary password work merely because the username is absent.
		if _, err := verifyPasswordContext(ctx, unknownLoginPHC, req.Password); err != nil {
			return nil, err
		}
		s.recordAuthEvent(ctx, nil, req.Username, models.AuthEventLoginFailed, false, meta, "user not found")
		// Счётчик показываем и для несуществующего логина (тот же ответ, что и при
		// неверном пароле) - иначе по наличию счётчика можно перебирать имена.
		return nil, s.loginFailureResponse(guardLease, req.Username, nil)
	}

	// Учётка заблокирована - не разрешаем попытки (даже с правильным паролем),
	// пока не истечёт lock-период. Это важно: иначе валидная попытка сбросила бы
	// счётчик и атакующий мог бы "разморозить" учётку угадав пароль в моменте.
	if user.LockedUntil != nil && user.LockedUntil.After(time.Now().UTC()) {
		remaining := secondsUntil(*user.LockedUntil)
		s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginLocked, false, meta,
			fmt.Sprintf("locked for %ds", remaining))
		return nil, s.lockoutError(remaining)
	}

	passwordMatches, verifyErr := verifyPasswordContext(ctx, user.Password, req.Password)
	if verifyErr != nil {
		if errors.Is(verifyErr, context.Canceled) || errors.Is(verifyErr, context.DeadlineExceeded) {
			return nil, verifyErr
		}
		// Хеш не разбирается - это не "человек ошибся паролем", а дефект данных
		// этой учётки. Считать его неверным паролем значит копить лестницу
		// блокировки на человеке, который мог ввести пароль верно (#2017).
		return nil, s.loginBadHash(ctx, user.Username, meta, verifyErr)
	}
	if !passwordMatches {
		var transition failedLoginTransition
		var response error
		err := withAuthTransitionContext(ctx, user.ID, func() error {
			var err error
			transition, err = s.registerFailedLogin(ctx, user.ID, user.Password)
			if err != nil {
				return err
			}
			// RAM-счётчик следует за успешным commit под той же полосой, что success/reset.
			response = s.loginFailureResponse(guardLease, transition.user.Username, transition.lockedUntil)
			return nil
		})
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
				return nil, err
			}
			var domain *apperr.Error
			if errors.As(err, &domain) && (domain.Code == http.StatusUnauthorized || domain.Code == http.StatusTooManyRequests) {
				if domain.Code == http.StatusTooManyRequests && transition.lockedUntil != nil {
					// Параллельная попытка уже поставила lock: это заблокированный вход,
					// а не новая неудача или повторный переход учётки в блокировку.
					s.recordAuthEvent(ctx, &transition.user.ID, transition.user.Username, models.AuthEventLoginLocked, false, meta,
						fmt.Sprintf("locked for %ss", domain.Headers["Retry-After"]))
				}
				return nil, err
			}
			return nil, s.loginUnavailable(ctx, user.Username, meta, "failed login state", err)
		}
		user = transition.user
		if transition.newlyLocked {
			s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventAccountLocked, false, nil,
				fmt.Sprintf("locked for %s after %d failed attempts (step %d)", transition.duration, maxFailedLoginsBeforeLock, user.LockoutLevel))
		}
		s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginFailed, false, meta, "wrong password")
		if transition.newlyLocked {
			s.notifyLoginBlocked(ctx, &user, maxFailedLoginsBeforeLock, *transition.lockedUntil)
		}
		return nil, response
	}

	verifiedHash := user.Password
	disabled := false
	var step loginCodeStep
	loginStage := "user lock"
	var accessToken, refreshJWT string
	err = withAuthTransitionContext(ctx, user.ID, func() error {
		err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			current, err := lockSessionUser(ctx, tx, user.ID)
			if err != nil {
				return err
			}
			if current.Password != verifiedHash {
				return apperr.Unauthorized("Неверный логин или пароль")
			}
			now := time.Now().UTC()
			if current.LockedUntil != nil && current.LockedUntil.After(now) {
				return s.lockoutError(secondsUntil(*current.LockedUntil))
			}
			if !current.IsActive {
				disabled = true
				return apperr.Forbidden("Учётная запись отключена. Обратитесь к администратору.")
			}
			loginStage = "maintenance lookup"
			if err := checkSessionMaintenance(ctx, tx, current, now); err != nil {
				return err
			}
			if s.requireLoginCode {
				loginStage = "login code"
				step, err = s.checkLoginCode(ctx, tx, current, meta, req)
				if err != nil || step.prompt != nil {
					// Commit counters and newly issued challenges without
					// creating credentials or resetting failed logins.
					return err
				}
				now = time.Now().UTC()
			}
			loginStage = "user preload"
			if err := tx.Preload("Organization").Preload("Company").Preload("UserType").First(current, current.ID).Error; err != nil {
				return err
			}
			familyID := uuid.NewString()
			accessToken, err = s.createAccessToken(current.Username, current.ID, current.TypeID, current.IsSuperAdmin, familyID)
			if err != nil {
				return err
			}
			refreshJWT, err = s.createRefreshJWT(current.Username)
			if err != nil {
				return err
			}
			loginStage = "successful login state"
			if err := tx.Model(current).Updates(map[string]any{"last_login_at": now, "failed_login_count": 0, "locked_until": nil, "lockout_level": 0, "last_failed_login_at": nil}).Error; err != nil {
				return err
			}
			rt := models.RefreshToken{UserID: current.ID, FamilyID: familyID, TokenHash: hashRefreshToken(refreshJWT), ExpiresAt: now.Add(s.refreshTTL), IPAddress: metaIPPtr(meta), UserAgent: metaUAPtr(meta)}
			loginStage = "refresh token store"
			if err := tx.Create(&rt).Error; err != nil {
				return err
			}
			loginStage = "session store"
			if err := createAuthSession(ctx, tx, current.ID, familyID, now); err != nil {
				return err
			}
			if meta != nil && meta.BrowserKey != "" {
				loginStage = "device binding"
				if err := BindDeviceLogin(ctx, tx, current.ID, familyID, meta.BrowserKey, meta.UserAgent, now); err != nil {
					return err
				}
				if step.verified && !current.IsBanned {
					if err := rememberLoginCode(ctx, tx, current.ID, BrowserKeyHash(meta.BrowserKey), now); err != nil {
						return err
					}
				}
				if current.IsBanned {
					if err := pauseDeviceFamily(tx, current.ID, familyID, now, true); err != nil {
						return err
					}
				}
			}
			user = *current
			return nil
		})
		if err != nil {
			return err
		}
		if step.prompt == nil {
			s.loginGuard.reset(ip)
		}
		return nil
	})
	if err != nil {
		if disabled {
			s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginFailed, false, meta, "account disabled")
		}
		var domain *apperr.Error
		if !errors.As(err, &domain) || (domain.Code == http.StatusServiceUnavailable && errors.Unwrap(domain) != nil) {
			slog.Error("вход не выполнен из-за ошибки транзакции", "stage", loginStage, "user_id", user.ID, "error", err)
			s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginError, false, meta, loginStage)
		}
		return nil, sessionTransactionError(err)
	}
	if step.prompt != nil {
		// Network I/O must not hold password capacity or transaction locks.
		release()
		guardLease.release()
		return s.finishLoginCode(ctx, step, &user, meta)
	}
	s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLoginSuccess, true, meta, "")

	return &models.LoginResponse{
		Token:          accessToken,
		RefreshToken:   refreshJWT,
		Organization:   user.Organization.Name,
		OrganizationID: user.OrganizationID,
		Company:        user.Company.Name,
		CompanyID:      user.CompanyID,
		TypeID:         user.TypeID,
		UserType:       user.UserType.Name,
		IsSuperAdmin:   user.IsSuperAdmin,
		IsBanned:       user.IsBanned,
	}, nil
}

// logRefreshDBError пишет сбой обращения к базе при обновлении токена в системный
// лог и в журнал событий, НЕ решая при этом, каким будет ответ вызывающему коду -
// вызывающий код мог уже принять решение по другой причине (см. reuse detection
// ниже, где сбой инвалидации семьи возвращает 503). Detail - только
// стадия, без текста ошибки драйвера: если userID уже известен, запись видна в
// личной истории входов пользователя (ListForUser фильтрует по user_id), а туда
// нельзя пересылать "pq: sorry, too many clients already" и подобное.
func (s *authService) logRefreshDBError(ctx context.Context, userID *int, username string, meta *RequestMeta, stage string, cause error) {
	slog.Error("обновление токена не выполнено из-за ошибки обращения к базе", "stage", stage, "username", username, "error", cause)
	s.recordAuthEvent(ctx, userID, username, models.AuthEventRefreshError, false, meta, stage)
}

// refreshUnavailable - ответ на СБОЙ обновления токена, а не на его невалидность:
// недоступная база, исчерпанный пул, сорванная запись ротации. Аналог
// loginUnavailable (#2006): 503, а не 401 - секундная авария базы не должна
// разлогинивать того, у кого в этот момент фоном продлевалась сессия (#2016),
// хотя его refresh-токен ещё вполне действителен. Клиент вправе повторить запрос
// тем же токеном.
func (s *authService) refreshUnavailable(ctx context.Context, userID *int, username string, meta *RequestMeta, stage string, cause error) error {
	s.logRefreshDBError(ctx, userID, username, meta, stage, cause)
	return apperr.New(http.StatusServiceUnavailable, "Не удалось обновить сессию из-за ошибки на сервере. Повторите попытку позже.", cause)
}

// RefreshToken обновляет пару access/refresh токенов с ротацией.
// Reuse detection: если пришёл валидный по подписи, но уже отозванный токен -
// это признак кражи (либо attacker, либо legitimate user использовал старую копию
// после ротации). Реакция: инвалидировать всю семью (family_id) и заставить
// перелогиниться. См. Auth0 refresh token rotation pattern.
func (s *authService) RefreshToken(ctx context.Context, req models.RefreshTokenRequest, meta *RequestMeta) (*models.TokenPairResponse, error) {
	raw := req.GetRefreshToken()
	claims, err := s.decodeRefreshToken(raw)
	if err != nil {
		return nil, apperr.Unauthorized("Invalid refresh token")
	}
	username, _ := claims.GetSubject()
	var user models.User
	if err := s.db.WithContext(ctx).Where("username = ?", username).First(&user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, apperr.Unauthorized("User not found")
		}
		return nil, s.refreshUnavailable(ctx, nil, username, meta, "user lookup", err)
	}
	var response models.TokenPairResponse
	var reused bool
	var reusedFamily string
	stage := "user lock"
	err = s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		current, err := lockSessionUser(ctx, tx, user.ID)
		if err != nil {
			return err
		}
		user = *current
		if !user.IsActive {
			return apperr.Forbidden("Учётная запись отключена")
		}
		stage = "browser lock"
		if err := lockRefreshBrowser(tx, user.ID, hashRefreshToken(raw)); err != nil {
			return err
		}
		var stored models.RefreshToken
		stage = "token lookup"
		err = tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ? AND token_hash = ?", user.ID, hashRefreshToken(raw)).First(&stored).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return apperr.Unauthorized("Invalid refresh token")
		}
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		if stored.FamilyID == "" || !stored.ExpiresAt.After(now) {
			return apperr.Unauthorized("Invalid refresh token, please log in again")
		}
		if stored.IsRevoked {
			if stored.RevokedAt != nil && now.Sub(*stored.RevokedAt) < refreshReuseGraceWindow {
				slog.Info("refresh token grace-window hit, treating as race not reuse", "user_id", user.ID, "family_id", stored.FamilyID, "revoked_age_ms", now.Sub(*stored.RevokedAt).Milliseconds())
				return apperr.Unauthorized("Token recently rotated, please retry")
			}
			stage = "family invalidation"
			if err := tx.Model(&models.RefreshToken{}).Where("user_id = ? AND family_id = ? AND is_revoked = false", user.ID, stored.FamilyID).Updates(map[string]any{"is_revoked": true, "revoked_at": now}).Error; err != nil {
				return err
			}
			if err := pauseDeviceFamily(tx, user.ID, stored.FamilyID, now, true); err != nil {
				return err
			}
			reused = true
			reusedFamily = stored.FamilyID
			return nil
		}
		stage = "maintenance lookup"
		if err := checkSessionMaintenance(ctx, tx, current, now); err != nil {
			return err
		}
		stage = "session deadline"
		if err := requireAuthSession(ctx, tx, user.ID, stored.FamilyID, time.Now().UTC()); err != nil {
			return err
		}
		stage = "token issuance"
		response.Token, err = s.createAccessToken(user.Username, user.ID, user.TypeID, user.IsSuperAdmin, stored.FamilyID)
		if err != nil {
			return err
		}
		response.RefreshToken, err = s.createRefreshJWT(user.Username)
		if err != nil {
			return err
		}
		stage = "token rotation"
		result := tx.Model(&models.RefreshToken{}).Where("id = ? AND user_id = ? AND is_revoked = false", stored.ID, user.ID).Updates(map[string]any{"is_revoked": true, "revoked_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return apperr.Unauthorized("Token recently rotated, please retry")
		}
		return tx.Create(&models.RefreshToken{UserID: user.ID, FamilyID: stored.FamilyID, TokenHash: hashRefreshToken(response.RefreshToken), ExpiresAt: now.Add(s.refreshTTL), IPAddress: metaIPPtr(meta), UserAgent: metaUAPtr(meta)}).Error
	})
	if err != nil {
		var domain *apperr.Error
		if errors.As(err, &domain) {
			if domain.Code == http.StatusServiceUnavailable && errors.Unwrap(domain) != nil {
				s.logRefreshDBError(ctx, &user.ID, username, meta, stage, err)
			}
			return nil, err
		}
		return nil, s.refreshUnavailable(ctx, &user.ID, username, meta, stage, err)
	}
	if reused {
		slog.Warn("refresh token reuse detected - family invalidated", "user_id", user.ID, "family_id", reusedFamily)
		s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventTokenReuseDetected, false, meta, "family_id="+reusedFamily)
		return nil, apperr.Unauthorized("Refresh token reuse detected, please log in again")
	}
	s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventRefresh, true, meta, "")
	return &response, nil
}

// Logout revokes the owner-bound family, including descendants of a rotated cookie.
func (s *authService) Logout(ctx context.Context, username string, req models.LogoutRequest, meta *RequestMeta) error {
	if req.GetRefreshToken() == "" {
		return nil
	}
	var user models.User
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("username = ?", username).First(&user).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil
			}
			return err
		}
		if _, err := lockSessionUser(ctx, tx, user.ID); err != nil {
			return err
		}
		hash := hashRefreshToken(req.GetRefreshToken())
		if err := lockRefreshBrowser(tx, user.ID, hash); err != nil {
			return err
		}
		var stored models.RefreshToken
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("user_id = ? AND token_hash = ?", user.ID, hash).First(&stored).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		q := tx.Model(&models.RefreshToken{}).Where("user_id = ? AND is_revoked = false", user.ID)
		if stored.FamilyID == "" {
			q = q.Where("id = ?", stored.ID)
		} else {
			q = q.Where("family_id = ?", stored.FamilyID)
		}
		now := time.Now().UTC()
		result := q.Updates(map[string]any{"is_revoked": true, "revoked_at": now})
		if result.Error != nil || result.RowsAffected == 0 {
			return result.Error
		}
		return pauseDeviceFamily(tx, user.ID, stored.FamilyID, now, false)
	})
	if err != nil {
		return sessionTransactionError(err)
	}
	if user.ID != 0 {
		s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLogout, true, meta, "")
	}
	return nil
}

func (s *authService) LogoutAll(ctx context.Context, username string) (int, error) {
	var count int64
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var user models.User
		if err := tx.Where("username = ?", username).First(&user).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return apperr.Unauthorized("User not found")
			}
			return err
		}
		if _, err := lockSessionUser(ctx, tx, user.ID); err != nil {
			return err
		}
		var err error
		count, err = revokeUserSessions(ctx, tx, user.ID, "", time.Now().UTC(), false)
		return err
	})
	if err != nil {
		return 0, sessionTransactionError(err)
	}
	return int(count), nil
}

// GetUserData возвращает профильные данные пользователя по username.
func (s *authService) GetUserData(ctx context.Context, username string) (*models.UserDataResponse, error) {
	var user models.User
	err := s.db.WithContext(ctx).
		Preload("Organization").
		Preload("Company").
		Where("username = ?", username).
		First(&user).Error
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusNotFound, "User not found")
	}

	return &models.UserDataResponse{
		Username:       user.Username,
		Organization:   user.Organization.Name,
		OrganizationID: user.OrganizationID,
		Company:        user.Company.Name,
		CompanyID:      user.CompanyID,
		LastName:       user.LastName,
		FirstName:      user.FirstName,
		MiddleName:     user.MiddleName,
		Phone:          user.Phone,
	}, nil
}

// GetCurrentUser возвращает полную информацию о текущем пользователе.
func (s *authService) GetCurrentUser(ctx context.Context, username string) (*models.CurrentUserResponse, error) {
	var user models.User
	err := s.db.WithContext(ctx).
		Preload("Organization").
		Preload("Company").
		Preload("UserType").
		Where("username = ?", username).
		First(&user).Error
	if err != nil {
		return nil, echo.NewHTTPError(http.StatusNotFound, "User not found")
	}

	return &models.CurrentUserResponse{
		ID:             user.ID,
		Username:       user.Username,
		Organization:   user.Organization.Name,
		OrganizationID: user.OrganizationID,
		Company:        user.Company.Name,
		CompanyID:      user.CompanyID,
		TypeID:         user.TypeID,
		UserType:       user.UserType.Name,
		UserTypeCode:   user.UserType.Code,
		IsSuperAdmin:   user.IsSuperAdmin,
		IsBanned:       user.IsBanned,
		LastName:       user.LastName,
		FirstName:      user.FirstName,
		MiddleName:     user.MiddleName,
		Position:       user.Position,
		Email:          user.Email,
		Phone:          user.Phone,
	}, nil
}

// GetUserTypes возвращает список всех типов пользователей.
func (s *authService) GetUserTypes(ctx context.Context) ([]models.UserType, error) {
	types := make([]models.UserType, 0)
	if err := s.db.WithContext(ctx).Order("id").Find(&types).Error; err != nil {
		return nil, echo.NewHTTPError(http.StatusInternalServerError, "Failed to fetch user types")
	}
	return types, nil
}

// failedLoginTransition хранит свежий снимок результата. newlyLocked означает
// новый переход; его событие и уведомление разрешены только после успешного commit.
// При уже действующем lock снимок нужен для LoginLocked, без штрафа и уведомления.
type failedLoginTransition struct {
	user        models.User
	lockedUntil *time.Time
	newlyLocked bool
	duration    time.Duration
}

// Вызывающий удерживает auth transition gate до применения postcommit RAM-эффекта.
// Пароль уже проверен: внутри row lock нет Argon2 или ожидания его семафора.
func (s *authService) registerFailedLogin(ctx context.Context, userID int, verifiedHash string) (failedLoginTransition, error) {
	var result failedLoginTransition
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		user, err := lockSessionUser(ctx, tx, userID)
		if err != nil {
			return err
		}
		if user.Password != verifiedHash {
			return apperr.Unauthorized("Неверный логин или пароль")
		}
		now := time.Now().UTC()
		if user.LockedUntil != nil && user.LockedUntil.After(now) {
			result.user = *user
			result.lockedUntil = user.LockedUntil
			return s.lockoutError(secondsUntil(*user.LockedUntil))
		}
		count := user.FailedLoginCount
		if user.LockedUntil != nil || user.LastFailedLoginAt == nil || now.Sub(*user.LastFailedLoginAt) > loginFailureWindow {
			count = 0
		}
		level := user.LockoutLevel
		if user.LastFailedLoginAt == nil || now.Sub(*user.LastFailedLoginAt) > lockoutLevelDecay {
			level = 0
		}
		count++
		updates := map[string]interface{}{
			"failed_login_count": count, "last_failed_login_at": now,
			"lockout_level": level, "locked_until": nil,
		}
		user.FailedLoginCount = count
		user.LastFailedLoginAt = &now
		user.LockoutLevel = level
		user.LockedUntil = nil
		if count >= maxFailedLoginsBeforeLock {
			result.duration = lockoutDuration(level)
			until := now.Add(result.duration)
			updates["locked_until"] = until
			updates["failed_login_count"] = 0
			updates["lockout_level"] = level + 1
			user.FailedLoginCount = 0
			user.LockedUntil = &until
			user.LockoutLevel = level + 1
			result.lockedUntil = &until
			result.newlyLocked = true
		}
		if err := tx.Model(user).Updates(updates).Error; err != nil {
			return err
		}
		result.user = *user
		return nil
	})
	return result, err
}

// notifyLoginBlocked создаёт персистентное уведомление о блокировке входа.
// Пользователь увидит его только после снятия блокировки (залогиниться и прочитать,
// пока учётка заперта, он не может) - запись всё равно нужна, она объясняет, что
// случилось и когда доступ вернётся. Best-effort: ошибка не должна ломать сам логин-флоу.
func (s *authService) notifyLoginBlocked(ctx context.Context, user *models.User, attempts int, lockedUntil time.Time) {
	if s.notificationService == nil {
		return
	}

	untilMSK := lockedUntil.In(moscowWorkModeLoc).Format("02.01.2006 15:04")
	message := fmt.Sprintf(
		"Слишком много неудачных попыток входа (%d) в вашу учётную запись. Вход заблокирован до %s (МСК).",
		attempts, untilMSK,
	)

	dataPayload := map[string]any{
		"attempts":     attempts,
		"locked_until": lockedUntil.UTC().Format(time.RFC3339),
	}
	dataBytes, err := json.Marshal(dataPayload)
	if err != nil {
		slog.Warn("не удалось сериализовать payload уведомления о блокировке входа", "error", err)
		return
	}
	dataStr := string(dataBytes)

	if err := s.notificationService.CreateForUser(
		withNotificationReference(ctx, notificationReference{Type: NotificationTypeLoginBlocked, Facts: notificationEventFacts{Attempts: attempts, Until: lockedUntil}}), user.ID,
		NotificationTypeLoginBlocked,
		"Вход временно заблокирован",
		message,
		&dataStr,
	); err != nil {
		slog.Warn("не удалось создать уведомление о блокировке входа", "user_id", user.ID, "error", err)
	}
}

// ResetLoginLockout снимает блокировку входа с учётной записи: обнуляет счётчик
// неудач, лестницу кулдаунов и сам лок, а заодно чистит per-IP счётчики адресов,
// с которых этот логин не проходил. Возвращает false, если сбрасывать было нечего.
func (s *authService) ResetLoginLockout(ctx context.Context, username string, actorUserID int) (bool, error) {
	var user models.User
	if err := s.db.WithContext(ctx).Where("username = ?", username).First(&user).Error; err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return false, err
		}
		return false, apperr.NotFound("Пользователь не найден")
	}
	var hadLockout bool
	err := withAuthTransitionContext(ctx, user.ID, func() error {
		if err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
			current, err := lockSessionUser(ctx, tx, user.ID)
			if err != nil {
				return err
			}
			user = *current
			hadLockout = user.LockedUntil != nil || user.FailedLoginCount > 0 || user.LockoutLevel > 0
			if !hadLockout {
				return nil
			}
			return tx.Model(current).Updates(map[string]interface{}{
				"failed_login_count": 0, "locked_until": nil,
				"lockout_level": 0, "last_failed_login_at": nil,
			}).Error
		}); err != nil {
			return err
		}
		s.loginGuard.resetUser(user.Username)
		return nil
	})
	if err != nil {
		return false, fmt.Errorf("reset login lockout: %w", err)
	}
	if !hadLockout {
		return false, nil
	}
	s.recordAuthEvent(ctx, &user.ID, user.Username, models.AuthEventLockoutReset, true, nil,
		fmt.Sprintf("сброшено администратором %s", s.usernameByID(ctx, actorUserID)))
	return true, nil
}

// usernameByID возвращает логин по id для человекочитаемых деталей событий.
// Пустой результат заменяется на id - деталь не должна теряться из-за неудачного запроса.
func (s *authService) usernameByID(ctx context.Context, userID int) string {
	if userID <= 0 {
		return "(система)"
	}
	var name string
	s.db.WithContext(ctx).Table("users").Select("username").Where("id = ?", userID).Scan(&name)
	if name == "" {
		return fmt.Sprintf("id=%d", userID)
	}
	return name
}

// recordAuthEvent пишет запись в auth_events. meta может быть nil (тесты/тесты
// без http-контекста). Ошибки логируются, но не пропагируются наверх - audit log
// best-effort, он не должен ломать основной login/logout flow.
func (s *authService) recordAuthEvent(ctx context.Context, userID *int, username, eventType string, success bool, meta *RequestMeta, detail string) {
	ip, ua := "", ""
	if meta != nil {
		ip = meta.IPAddress
		ua = meta.UserAgent
	}
	if len(ua) > 255 {
		ua = ua[:255]
	}
	if len(detail) > 255 {
		detail = detail[:255]
	}
	ev := models.AuthEvent{
		UserID:    userID,
		Username:  username,
		EventType: eventType,
		Success:   success,
		IPAddress: ip,
		UserAgent: ua,
		Detail:    detail,
	}
	if err := s.db.WithContext(ctx).Create(&ev).Error; err != nil {
		slog.Warn("failed to record auth event", "event_type", eventType, "username", username, "error", err)
	}
}

// metaIPPtr возвращает *string к IP из meta или nil если meta nil / IP пустой.
func metaIPPtr(meta *RequestMeta) *string {
	if meta == nil || meta.IPAddress == "" {
		return nil
	}
	v := meta.IPAddress
	return &v
}

// metaUAPtr - аналогично для UA.
func metaUAPtr(meta *RequestMeta) *string {
	if meta == nil || meta.UserAgent == "" {
		return nil
	}
	v := meta.UserAgent
	return &v
}

// --- Helpers ---

// DecodeAccessToken validates and parses an access JWT. Used by middleware.
func DecodeAccessToken(tokenString string, secret []byte) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method")
		}
		return secret, nil
	}, jwt.WithValidMethods([]string{"HS256"}))
	if err != nil {
		return nil, err
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, errors.New("invalid token")
	}
	return claims, nil
}

// RefreshCookieName - имя cookie с маркером продления сеанса. Объявлено здесь,
// а не в handlers: то же имя читает middleware доступа к загруженным файлам.
const RefreshCookieName = "refresh_token"

// DecodeRefreshToken проверяет подпись и срок маркера продления. Отзыв маркера
// эта проверка не видит - она не обращается к базе; для решений, где важен
// отзыв, берётся AuthService.RefreshToken.
func DecodeRefreshToken(tokenString string, secret []byte) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(t *jwt.Token) (interface{}, error) {
		if _, ok := t.Method.(*jwt.SigningMethodHMAC); !ok {
			return nil, fmt.Errorf("unexpected signing method")
		}
		return secret, nil
	}, jwt.WithValidMethods([]string{"HS256"}))
	if err != nil {
		return nil, err
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, errors.New("invalid token")
	}
	return claims, nil
}
