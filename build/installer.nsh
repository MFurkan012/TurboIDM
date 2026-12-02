; TurboIDM NSIS Kurulum Betiği
; 1) Mağaza dışı yerel .crx kilitlenmesini önlemek için eski HKCU Extensions kayıtları varsa temizler.
; 2) Yönetici (Admin) izni mevcutsa HKLM\SOFTWARE\Policies\...\ExtensionInstallAllowlist altına uzantı kimliğini ekler.

!include "LogicLib.nsh"

!ifndef TURBOIDM_ALLOWLIST_MACROS
!define TURBOIDM_ALLOWLIST_MACROS

!macro _AddTurboIdmToPolicyAllowlist SUBKEY
  StrCpy $R1 1
  ${DoWhile} $R1 <= 50
    ReadRegStr $R2 HKLM "${SUBKEY}" "$R1"
    ${If} $R2 == "plcgppilhhehkdhoblacedmgjgpmcnmo"
      ${ExitDo}
    ${ElseIf} $R2 == ""
      WriteRegStr HKLM "${SUBKEY}" "$R1" "plcgppilhhehkdhoblacedmgjgpmcnmo"
      ${ExitDo}
    ${EndIf}
    IntOp $R1 $R1 + 1
  ${Loop}
!macroend

!macro _RemoveTurboIdmFromPolicyAllowlist SUBKEY
  StrCpy $R1 1
  ${DoWhile} $R1 <= 50
    ReadRegStr $R2 HKLM "${SUBKEY}" "$R1"
    ${If} $R2 == "plcgppilhhehkdhoblacedmgjgpmcnmo"
      DeleteRegValue HKLM "${SUBKEY}" "$R1"
    ${EndIf}
    IntOp $R1 $R1 + 1
  ${Loop}
!macroend

!endif

!macro customInstall
  ; Kilitli yerel .crx uyarısına yol açan eski HKCU kayıtlarını temizle
  DeleteRegKey HKCU "Software\Google\Chrome\Extensions\plcgppilhhehkdhoblacedmgjgpmcnmo"
  DeleteRegKey HKCU "Software\Microsoft\Edge\Extensions\plcgppilhhehkdhoblacedmgjgpmcnmo"

  ; Yönetici izni varsa kurumsal ExtensionInstallAllowlist politikasına ekle
  UserInfo::GetAccountType
  Pop $R0
  ${If} $R0 == "Admin"
    !insertmacro _AddTurboIdmToPolicyAllowlist "SOFTWARE\Policies\Google\Chrome\ExtensionInstallAllowlist"
    !insertmacro _AddTurboIdmToPolicyAllowlist "SOFTWARE\Policies\Microsoft\Edge\ExtensionInstallAllowlist"
  ${EndIf}
!macroend

!macro customUnInstall
  DeleteRegKey HKCU "Software\Google\Chrome\Extensions\plcgppilhhehkdhoblacedmgjgpmcnmo"
  DeleteRegKey HKCU "Software\Microsoft\Edge\Extensions\plcgppilhhehkdhoblacedmgjgpmcnmo"

  UserInfo::GetAccountType
  Pop $R0
  ${If} $R0 == "Admin"
    !insertmacro _RemoveTurboIdmFromPolicyAllowlist "SOFTWARE\Policies\Google\Chrome\ExtensionInstallAllowlist"
    !insertmacro _RemoveTurboIdmFromPolicyAllowlist "SOFTWARE\Policies\Microsoft\Edge\ExtensionInstallAllowlist"
  ${EndIf}
!macroend
