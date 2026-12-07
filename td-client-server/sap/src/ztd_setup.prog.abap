REPORT ztd_setup.
PARAMETERS p_id TYPE ztd_route-route_id DEFAULT 'dev-qa' LOWER CASE OBLIGATORY.
PARAMETERS p_from TYPE ztd_route-from_sid DEFAULT sy-sysid OBLIGATORY.
PARAMETERS p_fcli TYPE ztd_route-from_cli DEFAULT sy-mandt OBLIGATORY.
PARAMETERS p_to TYPE ztd_route-to_sid OBLIGATORY.
PARAMETERS p_tcli TYPE ztd_route-to_cli OBLIGATORY.
PARAMETERS p_role TYPE ztd_route-approver DEFAULT 'Transport Approver' LOWER CASE OBLIGATORY.
PARAMETERS p_enable AS CHECKBOX DEFAULT 'X'.
PARAMETERS p_prod AS CHECKBOX DEFAULT space.
PARAMETERS p_fonly AS CHECKBOX DEFAULT space.
PARAMETERS p_force AS CHECKBOX DEFAULT space.
PARAMETERS p_task TYPE trkorr.
PARAMETERS p_save AS CHECKBOX DEFAULT space.
DATA systems TYPE STANDARD TABLE OF tmscsys.
DATA task TYPE e070.
DATA route TYPE ztd_route.
DATA objects TYPE STANDARD TABLE OF e071.
DATA object TYPE e071.
DATA keys TYPE STANDARD TABLE OF e071k.
DATA key TYPE e071k.

START-OF-SELECTION.
  AUTHORITY-CHECK OBJECT 'Z_TD_ACT' ID 'ACTVT' FIELD '02' ID 'ZTD_SID' FIELD p_to.
  IF sy-subrc <> 0.
    MESSAGE 'SAP setup requires Z_TD_ACT change authorization for this target.' TYPE 'E'.
  ENDIF.
  FIND REGEX '^[a-z][a-z0-9-]{0,39}$' IN p_id.
  IF sy-subrc <> 0. MESSAGE 'Use a route ID such as dev-qa or qa-prd.' TYPE 'E'. ENDIF.
  IF p_from = p_to AND p_fcli = p_tcli.
    MESSAGE 'Choose distinct source and target system/client endpoints.' TYPE 'E'.
  ENDIF.
  CALL FUNCTION 'TMS_CFG_READ_CONFIGURATION' TABLES tt_sys = systems EXCEPTIONS OTHERS = 1.
  IF sy-subrc <> 0. MESSAGE 'The active TMS domain configuration cannot be read.' TYPE 'E'. ENDIF.
  READ TABLE systems TRANSPORTING NO FIELDS WITH KEY sysnam = p_from.
  IF sy-subrc <> 0. MESSAGE 'The source SID is not in the active TMS domain.' TYPE 'E'. ENDIF.
  READ TABLE systems TRANSPORTING NO FIELDS WITH KEY sysnam = p_to.
  IF sy-subrc <> 0. MESSAGE 'The target SID is not in the active TMS domain.' TYPE 'E'. ENDIF.
  IF p_fonly = 'X' AND p_force <> 'X'. MESSAGE 'A force-only route must explicitly allow force.' TYPE 'E'. ENDIF.
  route-mandt = sy-mandt. route-route_id = p_id.
  route-from_sid = p_from. route-from_cli = p_fcli.
  route-to_sid = p_to. route-to_cli = p_tcli.
  route-approver = p_role. route-enabled = p_enable. route-force_ok = p_force. route-production = p_prod. route-force_only = p_fonly.
  WRITE: / '1. TD application route:', route-route_id,
    / '2. Source:', route-from_sid, route-from_cli,
    / '3. Target:', route-to_sid, route-to_cli,
    / '4. Approval role:', route-approver,
    / '5. Enabled:', route-enabled, 'Force allowed:', route-force_ok, 'Production target:', route-production,
    / 'This configures TD policy. Existing STMS transport routes are preserved.'.
  IF p_save <> 'X'.
    WRITE: / 'Preview only. Supply your modifiable transport task and select Save to record this configuration.'.
    RETURN.
  ENDIF.
  SELECT SINGLE * FROM e070 INTO task WHERE trkorr = p_task.
  IF sy-subrc <> 0 OR task-strkorr IS INITIAL OR task-trstatus <> 'D' OR task-as4user <> sy-uname.
    MESSAGE 'Choose your own modifiable transport task under an approved request.' TYPE 'E'.
  ENDIF.
  object-trkorr = p_task. object-pgmid = 'R3TR'. object-object = 'TABU'. object-obj_name = 'ZTD_ROUTE'. object-objfunc = 'K'.
  APPEND object TO objects.
  key-trkorr = p_task. key-pgmid = 'R3TR'. key-object = 'TABU'. key-objname = 'ZTD_ROUTE'.
  key-mastertype = 'TABU'. key-mastername = 'ZTD_ROUTE'.
  key-tabkey(3) = sy-mandt. key-tabkey+3(40) = p_id.
  APPEND key TO keys.
  CALL FUNCTION 'TR_APPEND_TO_COMM_OBJS_KEYS' EXPORTING wi_trkorr = p_task
    TABLES wt_e071 = objects wt_e071k = keys EXCEPTIONS OTHERS = 1.
  IF sy-subrc <> 0.
    ROLLBACK WORK.
    MESSAGE 'SAP rejected recording this configuration key. No TD configuration was changed.' TYPE 'E'.
  ENDIF.
  MODIFY ztd_route FROM route.
  IF sy-subrc <> 0.
    ROLLBACK WORK.
    MESSAGE 'The TD configuration row could not be saved. Inspect the transport task before retrying.' TYPE 'E'.
  ENDIF.
  COMMIT WORK AND WAIT.
  WRITE: / 'Configuration saved and its exact table key recorded in task', p_task,
    / 'Repeat for the next approved route. Release/import the configuration using normal CTS procedures.',
    / 'No passwords, user master records, TD request data or operation history were added to the transport.'.
