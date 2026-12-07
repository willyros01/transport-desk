CLASS zcl_td_gateway DEFINITION PUBLIC FINAL CREATE PRIVATE.
  PUBLIC SECTION.
    TYPE-POOLS ctslg.
    TYPES: BEGIN OF ty_object,
             program_id TYPE string, object_type TYPE string, name TYPE string,
           END OF ty_object.
    TYPES ty_objects TYPE STANDARD TABLE OF ty_object WITH DEFAULT KEY.
    TYPES: BEGIN OF ty_task,
             id TYPE string, creator_id TYPE string, status TYPE string,
           END OF ty_task.
    TYPES ty_tasks TYPE STANDARD TABLE OF ty_task WITH DEFAULT KEY.
    TYPES ty_strings TYPE STANDARD TABLE OF string WITH DEFAULT KEY.
    TYPES: BEGIN OF ty_request,
             id TYPE string, description TYPE string, creator_id TYPE string,
             requester_id TYPE string, status TYPE string, type TYPE string,
             source_sid TYPE string, source_client TYPE string, changed_at TYPE string,
             objects TYPE ty_objects, tasks TYPE ty_tasks, dependencies TYPE ty_strings,
           END OF ty_request.
    TYPES ty_requests TYPE STANDARD TABLE OF ty_request WITH DEFAULT KEY.
    TYPES: BEGIN OF ty_route,
             id TYPE string, from TYPE string, to TYPE string, approvers TYPE ty_strings, is_production TYPE c LENGTH 1, force_only TYPE c LENGTH 1,
           END OF ty_route.
    TYPES ty_routes TYPE STANDARD TABLE OF ty_route WITH DEFAULT KEY.
    TYPES: BEGIN OF ty_landscape,
             entry TYPE string, systems TYPE ty_strings, routes TYPE ty_routes,
             discovered_systems TYPE ty_strings,
           END OF ty_landscape.
    TYPES: BEGIN OF ty_step,
             at TYPE string, code TYPE i, message TYPE string,
           END OF ty_step.
    TYPES ty_steps TYPE STANDARD TABLE OF ty_step WITH DEFAULT KEY.
    TYPES: BEGIN OF ty_job,
             operation_id TYPE string, job_id TYPE string, transport_id TYPE string,
             target TYPE string, status TYPE string, started_at TYPE string,
             finished_at TYPE string, code TYPE i, completion_verified TYPE c LENGTH 1,
             steps TYPE ty_steps,
           END OF ty_job.
    TYPES: BEGIN OF ty_log,
             path TYPE string, text TYPE string,
           END OF ty_log.
    TYPES: BEGIN OF ty_reply,
             protocol TYPE string, schema TYPE i, ok TYPE c LENGTH 1,
             error_code TYPE string, error_text TYPE string,
             ready TYPE c LENGTH 1, sap_basis TYPE string, gateway_version TYPE string,
             operations TYPE ty_strings, landscape TYPE ty_landscape,
             requests TYPE ty_requests, queue TYPE ty_requests, job TYPE ty_job,
             request TYPE ty_request, added TYPE c LENGTH 1, log TYPE ty_log,
           END OF ty_reply.
    TYPES: BEGIN OF ty_operation,
             operation_id TYPE c LENGTH 36, transport_id TYPE trkorr,
             target_sid TYPE tmscsys-sysnam, target_client TYPE mandt,
             actor TYPE string, reason TYPE string, force TYPE c LENGTH 1,
             job_name TYPE tbtcjob-jobname, job_count TYPE tbtcjob-jobcount,
             dispatched TYPE c LENGTH 1, tp_key TYPE tmstpkey,
             stdout TYPE string, job TYPE ty_job,
           END OF ty_operation.
    CLASS-METHODS dispatch IMPORTING iv_operation TYPE string iv_request TYPE trkorr
      iv_target TYPE string iv_operation_id TYPE string iv_force TYPE c
      iv_reason TYPE string iv_actor TYPE string RETURNING VALUE(json) TYPE string.
    CLASS-METHODS run_import IMPORTING VALUE(operation_id) TYPE string RAISING zcx_td_error.
  PRIVATE SECTION.
    CLASS-METHODS utc_now RETURNING VALUE(value) TYPE string.
    CLASS-METHODS require_auth IMPORTING activity TYPE c system_id TYPE tmscsys-sysnam RAISING zcx_td_error.
    CLASS-METHODS landscape RETURNING VALUE(value) TYPE ty_landscape RAISING zcx_td_error.
    CLASS-METHODS request_info IMPORTING request_id TYPE trkorr full TYPE c DEFAULT 'X' RETURNING VALUE(value) TYPE ty_request RAISING zcx_td_error.
    CLASS-METHODS queue IMPORTING target_sid TYPE tmscsys-sysnam target_client TYPE mandt RETURNING VALUE(value) TYPE ty_requests RAISING zcx_td_error.
    CLASS-METHODS load_operation IMPORTING VALUE(operation_id) TYPE string RETURNING VALUE(value) TYPE ty_operation RAISING zcx_td_error.
    CLASS-METHODS save_operation IMPORTING value TYPE ty_operation.
    CLASS-METHODS start_import IMPORTING request_id TYPE trkorr target_sid TYPE tmscsys-sysnam target_client TYPE mandt
      operation_id TYPE string actor TYPE string reason TYPE string force TYPE c RETURNING VALUE(value) TYPE ty_operation RAISING zcx_td_error.
    CLASS-METHODS refresh_operation CHANGING value TYPE ty_operation RAISING zcx_td_error.
    CLASS-METHODS get_status_rows IMPORTING target_sid TYPE tmscsys-sysnam RETURNING VALUE(value) TYPE REF TO data RAISING zcx_td_error.
    CLASS-METHODS check_profile RAISING zcx_td_error.
    CLASS-METHODS lock IMPORTING VALUE(operation_id) TYPE string RAISING zcx_td_error.
    CLASS-METHODS unlock IMPORTING VALUE(operation_id) TYPE string.
ENDCLASS.

CLASS zcl_td_gateway IMPLEMENTATION.
  METHOD utc_now.
    DATA stamp TYPE timestamp.
    DATA compact TYPE c LENGTH 14.
    GET TIME STAMP FIELD stamp.
    WRITE stamp TO compact NO-GROUPING NO-SIGN DECIMALS 0.
    CONDENSE compact NO-GAPS.
    CONCATENATE compact(4) '-' compact+4(2) '-' compact+6(2) 'T'
      compact+8(2) ':' compact+10(2) ':' compact+12(2) 'Z' INTO value.
  ENDMETHOD.
  METHOD require_auth.
    AUTHORITY-CHECK OBJECT 'Z_TD_ACT' ID 'ACTVT' FIELD activity ID 'ZTD_SID' FIELD system_id.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'RFC_NOT_AUTHORIZED'
        error_text = 'The SAP technical user lacks the requested Transport Desk target authorization.'.
    ENDIF.
  ENDMETHOD.
  METHOD lock.
    DATA key TYPE rstable-varkey.
    CONCATENATE sy-mandt operation_id INTO key.
    CALL FUNCTION 'ENQUEUE_E_TABLE' EXPORTING tabname = 'ZTD_STORE' varkey = key _scope = '1' _wait = 'X'
      EXCEPTIONS foreign_lock = 1 system_failure = 2 OTHERS = 3.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_OPERATION_BUSY'
        error_text = 'This operation is already being processed; query its status again.'.
    ENDIF.
  ENDMETHOD.
  METHOD unlock.
    DATA key TYPE rstable-varkey.
    CONCATENATE sy-mandt operation_id INTO key.
    CALL FUNCTION 'DEQUEUE_E_TABLE' EXPORTING tabname = 'ZTD_STORE' varkey = key _scope = '1'.
  ENDMETHOD.
  METHOD load_operation.
    IMPORT operation = value FROM DATABASE ztd_store(td) ID operation_id.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'OPERATION_NOT_FOUND'
        error_text = 'SAP has no persisted operation with this identifier.'.
    ENDIF.
  ENDMETHOD.
  METHOD save_operation.
    DATA key TYPE string.
    key = value-operation_id.
    EXPORT operation = value TO DATABASE ztd_store(td) ID key.
    COMMIT WORK AND WAIT.
  ENDMETHOD.
  METHOD landscape.
    DATA systems TYPE STANDARD TABLE OF tmscsys.
    DATA system LIKE LINE OF systems.
    DATA routes TYPE STANDARD TABLE OF ztd_route.
    DATA route LIKE LINE OF routes.
    DATA normalized TYPE ty_route.
    DATA endpoint TYPE string.
    CALL FUNCTION 'TMS_CFG_READ_CONFIGURATION' TABLES tt_sys = systems EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'TMS_CONFIGURATION_UNAVAILABLE'
        error_text = 'SAP could not read the active TMS domain configuration.'.
    ENDIF.
    value-entry = sy-sysid.
    LOOP AT systems INTO system.
      endpoint = system-sysnam.
      APPEND endpoint TO value-discovered_systems.
    ENDLOOP.
    SELECT * FROM ztd_route INTO TABLE routes WHERE enabled = 'X'.
    LOOP AT routes INTO route.
      READ TABLE systems TRANSPORTING NO FIELDS WITH KEY sysnam = route-from_sid.
      IF sy-subrc <> 0.
        RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'TMS_ROUTE_INVALID' error_text = 'A configured TD source is not a member of the active TMS domain.'.
      ENDIF.
      READ TABLE systems TRANSPORTING NO FIELDS WITH KEY sysnam = route-to_sid.
      IF sy-subrc <> 0.
        RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'TMS_ROUTE_INVALID' error_text = 'A configured TD target is not a member of the active TMS domain.'.
      ENDIF.
      CLEAR normalized.
      normalized-id = route-route_id. normalized-is_production = route-production. normalized-force_only = route-force_only.
      CONCATENATE route-from_sid '/' route-from_cli INTO normalized-from.
      CONCATENATE route-to_sid '/' route-to_cli INTO normalized-to.
      endpoint = route-approver.
      APPEND endpoint TO normalized-approvers.
      APPEND normalized TO value-routes.
      APPEND normalized-from TO value-systems.
      APPEND normalized-to TO value-systems.
    ENDLOOP.
    SORT value-systems.
    DELETE ADJACENT DUPLICATES FROM value-systems.
  ENDMETHOD.
  METHOD request_info.
    DATA header TYPE e070.
    DATA description TYPE e07t-as4text.
    DATA objects TYPE STANDARD TABLE OF e071.
    DATA object TYPE e071.
    DATA normalized TYPE ty_object.
    DATA tasks TYPE STANDARD TABLE OF e070.
    DATA task TYPE e070.
    DATA normalized_task TYPE ty_task.
    SELECT SINGLE * FROM e070 INTO header WHERE trkorr = request_id.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_REQUEST_NOT_FOUND' error_text = 'This request is not present in the entry system transport organizer.'.
    ENDIF.
    SELECT SINGLE as4text FROM e07t INTO description WHERE trkorr = request_id AND langu = sy-langu.
    value-id = header-trkorr.
    value-description = description.
    value-creator_id = header-as4user.
    value-source_sid = header-trkorr(3).
    value-source_client = sy-mandt.
    IF header-trstatus = 'R'. value-status = 'Released'. ELSE. value-status = 'Modifiable'. ENDIF.
    IF header-trfunction = 'W'. value-type = 'Customizing'. ELSE. value-type = 'Workbench'. ENDIF.
    IF full <> 'X'. RETURN. ENDIF.
    SELECT * FROM e071 INTO TABLE objects UP TO 2000 ROWS WHERE trkorr = request_id.
    LOOP AT objects INTO object.
      normalized-program_id = object-pgmid. normalized-object_type = object-object. normalized-name = object-obj_name.
      APPEND normalized TO value-objects.
    ENDLOOP.
    SELECT * FROM e070 INTO TABLE tasks WHERE strkorr = request_id.
    LOOP AT tasks INTO task.
      normalized_task-id = task-trkorr. normalized_task-creator_id = task-as4user.
      IF task-trstatus = 'R'. normalized_task-status = 'Released'. ELSE. normalized_task-status = 'Modifiable'. ENDIF.
      APPEND normalized_task TO value-tasks.
    ENDLOOP.
  ENDMETHOD.
  METHOD queue.
    DATA buffer TYPE STANDARD TABLE OF tmsbuffer.
    DATA row TYPE tmsbuffer.
    DATA request TYPE ty_request.
    FIELD-SYMBOLS <client> TYPE any.
    FIELD-SYMBOLS <description> TYPE any.
    require_auth( activity = '03' system_id = target_sid ).
    CALL FUNCTION 'TMS_MGR_READ_TRANSPORT_QUEUE' EXPORTING iv_system = target_sid iv_collect_data = 'X'
      iv_monitor = space iv_verbose = space TABLES tt_buffer = buffer EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_QUEUE_UNAVAILABLE' error_text = 'TMS could not collect the target import queue. Check target connectivity and TMS authorizations.'.
    ENDIF.
    LOOP AT buffer INTO row.
      ASSIGN COMPONENT 'TARCLI' OF STRUCTURE row TO <client>.
      IF sy-subrc = 0 AND <client> IS NOT INITIAL AND <client> <> target_client. CONTINUE. ENDIF.
      TRY. request = request_info( request_id = row-trkorr full = space ).
        CATCH zcx_td_error.
          CLEAR request. request-id = row-trkorr. request-status = 'Released'. request-source_sid = row-trkorr(3).
          ASSIGN COMPONENT 'AS4TEXT' OF STRUCTURE row TO <description>.
          IF sy-subrc = 0. request-description = <description>. ENDIF.
      ENDTRY.
      APPEND request TO value.
      IF lines( value ) >= 2000. EXIT. ENDIF.
    ENDLOOP.
  ENDMETHOD.
  METHOD check_profile.
    DATA fields TYPE STANDARD TABLE OF dfies.
    DATA status_field TYPE dfies.
    DATA domain_values TYPE STANDARD TABLE OF dd07v.
    DATA domain_value TYPE dd07v.
    DATA name TYPE tfdir-funcname.
    DATA required TYPE ty_strings.
    DATA text TYPE string.
    DATA status_parameter TYPE fupararef.
    APPEND 'TMS_MGR_IMPORT_TR_REQUEST' TO required.
    APPEND 'TMS_MGR_READ_TRANSPORT_QUEUE' TO required.
    APPEND 'TMS_MGR_READ_TP_LOGTAB' TO required.
    APPEND 'TRINT_RELEASE_REQUEST' TO required.
    APPEND 'TR_READ_GLOBAL_INFO_OF_REQUEST' TO required.
    APPEND 'TMS_MGR_MAINTAIN_TR_QUEUE' TO required.
    LOOP AT required INTO text.
      name = text.
      SELECT SINGLE funcname FROM tfdir INTO name WHERE funcname = name.
      IF sy-subrc <> 0.
        RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INTERFACE_UNSUPPORTED' error_text = 'A required standard CTS/TMS function is missing on this SAP release.'.
      ENDIF.
    ENDLOOP.
    SELECT SINGLE * FROM fupararef INTO status_parameter WHERE funcname = 'TMS_MGR_READ_TP_LOGTAB' AND paramtype = 'T' AND structure = 'TPSTAT'.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'The installed TMS status-reader signature is not supported by this gateway profile.'.
    ENDIF.
    CALL FUNCTION 'DDIF_FIELDINFO_GET' EXPORTING tabname = 'TPSTAT' langu = 'E' TABLES dfies_tab = fields EXCEPTIONS OTHERS = 1.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'SAP cannot describe its tp status structure.'.
    ENDIF.
    REFRESH required.
    APPEND 'TIMESTAMP' TO required. APPEND 'TRKORR' TO required. APPEND 'STATUS' TO required. APPEND 'RETCODE' TO required.
    LOOP AT required INTO text.
      READ TABLE fields TRANSPORTING NO FIELDS WITH KEY fieldname = text.
      IF sy-subrc <> 0.
        RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'The tp status record lacks a required correlation or final-result field.'.
      ENDIF.
    ENDLOOP.
    LOOP AT fields INTO status_field WHERE fieldname = 'STATUS'. EXIT. ENDLOOP.
    IF sy-subrc <> 0 OR status_field-domname IS INITIAL.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'SAP tp status has no recognized status domain.'.
    ENDIF.
    CALL FUNCTION 'DD_DOMVALUES_GET' EXPORTING domname = status_field-domname text = 'X' langu = 'E'
      TABLES dd07v_tab = domain_values EXCEPTIONS OTHERS = 1.
    READ TABLE domain_values INTO domain_value WITH KEY domvalue_l = 'F'.
    text = domain_value-ddtext. TRANSLATE text TO UPPER CASE.
    IF sy-subrc <> 0 OR ( text NS 'FINISH' AND text NS 'COMPLET' ).
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'The installed SAP dictionary does not confirm the finished-status interpretation. No result will be guessed.'.
    ENDIF.
  ENDMETHOD.
  METHOD get_status_rows.
    DATA parameters TYPE abap_func_parmbind_tab.
    DATA parameter TYPE abap_func_parmbind.
    DATA exceptions TYPE abap_func_excpbind_tab.
    DATA exception TYPE abap_func_excpbind.
    DATA meta TYPE fupararef.
    DATA name TYPE rs38l_fnam VALUE 'TMS_MGR_READ_TP_LOGTAB'.
    DATA target TYPE tmscsys-sysnam.
    DATA blank TYPE c LENGTH 1.
    FIELD-SYMBOLS <rows> TYPE ANY TABLE.
    CREATE DATA value TYPE STANDARD TABLE OF tpstat.
    target = target_sid.
    SELECT SINGLE * FROM fupararef INTO meta WHERE funcname = name AND paramtype = 'T' AND structure = 'TPSTAT'.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_PROFILE_UNSUPPORTED' error_text = 'The tp status reader has an unsupported table interface.'.
    ENDIF.
    parameter-name = meta-parameter. parameter-kind = abap_func_tables. parameter-value = value. INSERT parameter INTO TABLE parameters.
    CLEAR parameter. parameter-name = 'IV_SYSTEM'. parameter-kind = abap_func_exporting. GET REFERENCE OF target INTO parameter-value. INSERT parameter INTO TABLE parameters.
    CLEAR parameter. parameter-name = 'IV_MONITOR'. parameter-kind = abap_func_exporting. GET REFERENCE OF blank INTO parameter-value.
    SELECT SINGLE * FROM fupararef INTO meta WHERE funcname = name AND parameter = 'IV_MONITOR'.
    IF sy-subrc = 0. INSERT parameter INTO TABLE parameters. ENDIF.
    exception-name = 'OTHERS'. exception-value = 1. INSERT exception INTO TABLE exceptions.
    CALL FUNCTION name PARAMETER-TABLE parameters EXCEPTION-TABLE exceptions.
    IF sy-subrc <> 0.
      RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_STATUS_UNAVAILABLE' error_text = 'TMS could not read the target tp status records.'.
    ENDIF.
  ENDMETHOD.
  METHOD start_import.
    DATA previous TYPE ty_operation.
    DATA data_error TYPE REF TO zcx_td_error.
    DATA requests TYPE ty_requests.
    DATA step TYPE ty_step.
    lock( operation_id ).
    TRY.
        TRY.
            previous = load_operation( operation_id ).
            IF previous-transport_id <> request_id OR previous-target_sid <> target_sid OR previous-target_client <> target_client.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'OPERATION_CONFLICT' error_text = 'This operation identifier belongs to another transport or target.'.
            ENDIF.
            value = previous. unlock( operation_id ). RETURN.
          CATCH zcx_td_error INTO DATA_ERROR.
            IF DATA_ERROR->code <> 'OPERATION_NOT_FOUND'. RAISE EXCEPTION DATA_ERROR. ENDIF.
        ENDTRY.
        require_auth( activity = '16' system_id = target_sid ).
        requests = queue( target_sid = target_sid target_client = target_client ).
        READ TABLE requests TRANSPORTING NO FIELDS WITH KEY id = request_id.
        IF sy-subrc <> 0.
          RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'NOT_IN_QUEUE' error_text = 'The transport is absent from the selected target/client import queue.'.
        ENDIF.
        value-operation_id = operation_id. value-transport_id = request_id.
        value-target_sid = target_sid. value-target_client = target_client.
        value-actor = actor. value-reason = reason. value-force = force.
        CONCATENATE 'TD_' operation_id INTO value-job_name.
        CALL FUNCTION 'JOB_OPEN' EXPORTING jobname = value-job_name IMPORTING jobcount = value-job_count EXCEPTIONS OTHERS = 1.
        IF sy-subrc <> 0.
          RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_JOB_CREATE_FAILED' error_text = 'SAP could not reserve the transport dispatch job.'.
        ENDIF.
        value-job-operation_id = operation_id. value-job-transport_id = request_id.
        CONCATENATE value-job_name '/' value-job_count INTO value-job-job_id.
        CONCATENATE target_sid '/' target_client INTO value-job-target.
        value-job-status = 'Prepared'. value-job-started_at = utc_now( ).
        step-at = value-job-started_at. step-message = 'SAP dispatch job reserved; no import completion is implied.'. APPEND step TO value-job-steps.
        save_operation( value ).
        value-job-status = 'Running'. save_operation( value ).
        SUBMIT ztd_import WITH p_op = operation_id USER sy-uname VIA JOB value-job_name NUMBER value-job_count AND RETURN.
        CALL FUNCTION 'JOB_CLOSE' EXPORTING jobname = value-job_name jobcount = value-job_count strtimmed = 'X' EXCEPTIONS OTHERS = 1.
        IF sy-subrc <> 0.
          value-job-status = 'Unknown'. save_operation( value ).
          RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_JOB_START_UNCERTAIN' error_text = 'SAP did not confirm job release. Query this same operation; do not create another import.'.
        ENDIF.
        unlock( operation_id ).
      CATCH zcx_td_error INTO DATA_ERROR.
        unlock( operation_id ). RAISE EXCEPTION DATA_ERROR.
    ENDTRY.
  ENDMETHOD.
  METHOD run_import.
    DATA operation TYPE ty_operation.
    DATA data_error TYPE REF TO zcx_td_error.
    DATA code TYPE stpa-retcode.
    DATA output TYPE STANDARD TABLE OF tpstdout.
    DATA line TYPE tpstdout.
    DATA text TYPE string.
    DATA step TYPE ty_step.
    FIELD-SYMBOLS <line> TYPE any.
    lock( operation_id ).
    TRY.
        operation = load_operation( operation_id ).
        IF operation-dispatched = 'X'. unlock( operation_id ). RETURN. ENDIF.
        require_auth( activity = '16' system_id = operation-target_sid ).
        operation-dispatched = 'X'.
        save_operation( operation ).
        CALL FUNCTION 'TMS_MGR_IMPORT_TR_REQUEST'
          EXPORTING iv_system = operation-target_sid iv_request = operation-transport_id iv_client = operation-target_client
            iv_monitor = space iv_verbose = space iv_force = operation-force
          IMPORTING ev_tp_ret_code = code ev_tpstat_key = operation-tp_key
          TABLES tt_stdout = output EXCEPTIONS OTHERS = 1.
        IF sy-subrc <> 0 OR operation-tp_key IS INITIAL.
          operation-job-status = 'Unknown'.
          step-at = utc_now( ). step-code = code. step-message = 'TMS dispatch returned no correlatable tp status key. Inspect SAP; automatic redispatch is prohibited.'.
          APPEND step TO operation-job-steps. save_operation( operation ). unlock( operation_id ). RETURN.
        ENDIF.
        LOOP AT output INTO line.
          ASSIGN COMPONENT 'LINE' OF STRUCTURE line TO <line>.
          IF sy-subrc = 0. text = <line>. CONCATENATE operation-stdout text cl_abap_char_utilities=>newline INTO operation-stdout. ENDIF.
        ENDLOOP.
        operation-job-status = 'Running'.
        step-at = utc_now( ). step-code = code. step-message = 'TMS returned a tp key. Final completion must be confirmed by the matching tp status record.'.
        APPEND step TO operation-job-steps. save_operation( operation ). unlock( operation_id ).
      CATCH zcx_td_error INTO DATA_ERROR.
        unlock( operation_id ). RAISE EXCEPTION DATA_ERROR.
    ENDTRY.
  ENDMETHOD.
  METHOD refresh_operation.
    DATA rows TYPE REF TO data.
    DATA step TYPE ty_step.
    DATA key TYPE string.
    DATA request TYPE string.
    DATA status TYPE string.
    DATA code TYPE i.
    FIELD-SYMBOLS <rows> TYPE ANY TABLE.
    FIELD-SYMBOLS <row> TYPE any.
    FIELD-SYMBOLS <field> TYPE any.
    IF value-job-status = 'Completed' OR value-tp_key IS INITIAL. RETURN. ENDIF.
    check_profile( ).
    rows = get_status_rows( value-target_sid ). ASSIGN rows->* TO <rows>.
    LOOP AT <rows> ASSIGNING <row>.
      ASSIGN COMPONENT 'TIMESTAMP' OF STRUCTURE <row> TO <field>.
      IF sy-subrc <> 0. CONTINUE. ENDIF. key = <field>.
      IF key <> value-tp_key. CONTINUE. ENDIF.
      ASSIGN COMPONENT 'TRKORR' OF STRUCTURE <row> TO <field>.
      IF sy-subrc <> 0. CONTINUE. ENDIF. request = <field>.
      IF request <> value-transport_id. CONTINUE. ENDIF.
      ASSIGN COMPONENT 'STATUS' OF STRUCTURE <row> TO <field>.
      IF sy-subrc <> 0. CONTINUE. ENDIF. status = <field>.
      IF status <> 'F'. CONTINUE. ENDIF.
      ASSIGN COMPONENT 'RETCODE' OF STRUCTURE <row> TO <field>.
      IF sy-subrc <> 0. CONTINUE. ENDIF. code = <field>.
      value-job-code = code. value-job-status = 'Completed'. value-job-completion_verified = 'X'.
      value-job-finished_at = utc_now( ).
      step-at = value-job-finished_at. step-code = code. step-message = 'The target tp status confirms this exact transport and tp key finished.'.
      APPEND step TO value-job-steps. save_operation( value ). EXIT.
    ENDLOOP.
  ENDMETHOD.
  METHOD dispatch.
    DATA reply TYPE ty_reply.
    DATA data_error TYPE REF TO zcx_td_error.
    DATA system_error TYPE REF TO cx_root.
    DATA target_sid TYPE tmscsys-sysnam.
    DATA target_client TYPE mandt.
    DATA operation TYPE ty_operation.
    DATA route TYPE ztd_route.
    DATA routes TYPE STANDARD TABLE OF ztd_route.
    DATA headers TYPE STANDARD TABLE OF e070.
    DATA header TYPE e070.
    DATA request TYPE ty_request.
    DATA requests TYPE ty_requests.
    DATA endpoint TYPE string.
    DATA item TYPE string.
    DATA release_request TYPE trkorr.
    DATA command TYPE stpa-command.
    DATA return_code TYPE stpa-retcode.
    DATA parameter_table TYPE abap_func_parmbind_tab.
    DATA parameter TYPE abap_func_parmbind.
    DATA exception_table TYPE abap_func_excpbind_tab.
    DATA exception TYPE abap_func_excpbind.
    DATA meta TYPE fupararef.
    DATA blank TYPE c LENGTH 1.
    DATA force TYPE c LENGTH 1.
    DATA invalid TYPE c LENGTH 1.
    DATA cofile TYPE ctslg_cofile.
    DATA cofile_json TYPE string.
    DATA status_rows TYPE REF TO data.
    reply-protocol = 'TD_SAP_RFC_1'. reply-schema = 1. reply-gateway_version = '1'.
    target_sid = sy-sysid.
    TRY.
        IF iv_target IS NOT INITIAL.
          FIND REGEX '^[A-Z][A-Z0-9]{2}/[0-9]{3}$' IN iv_target.
          IF sy-subrc <> 0.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_TARGET' error_text = 'Use a SID and a three-digit client.'.
          ENDIF.
          target_sid = iv_target(3). target_client = iv_target+4(3).
        ENDIF.
        IF ( iv_operation = 'QUEUE' OR iv_operation = 'IMPORT' OR iv_operation = 'STATUS' OR iv_operation = 'LOG' OR iv_operation = 'ADD_QUEUE' ) AND iv_target IS INITIAL.
          RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_TARGET' error_text = 'This operation requires an explicit target SID/client.'.
        ENDIF.
        IF iv_force <> space AND iv_force <> 'X'.
          RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_FORCE_OPTION' error_text = 'Choose the explicit normal or forced operation option.'.
        ENDIF.
        require_auth( activity = '03' system_id = target_sid ).
        IF iv_operation = 'IMPORT' OR iv_operation = 'STATUS' OR iv_operation = 'LOG'.
          FIND REGEX '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' IN iv_operation_id.
          IF sy-subrc <> 0.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_OPERATION_ID' error_text = 'A persistent UUID operation identifier is required.'.
          ENDIF.
        ENDIF.
        IF iv_operation = 'IMPORT' OR iv_operation = 'RELEASE' OR iv_operation = 'ADD_QUEUE' OR iv_operation = 'DETAIL'.
          FIND REGEX '^[A-Z][A-Z0-9]{2}K[A-Z0-9]{6}$' IN iv_request.
          IF sy-subrc <> 0.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_REQUEST' error_text = 'A valid transport request number is required.'.
          ENDIF.
          IF iv_operation <> 'DETAIL' AND ( iv_actor IS INITIAL OR strlen( iv_actor ) > 100 OR strlen( iv_reason ) > 500 ).
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_ACTOR_REQUIRED' error_text = 'Every change requires the named TD actor and a valid audit reason.'.
          ENDIF.
        ENDIF.
        IF iv_force = 'X'.
          require_auth( activity = '02' system_id = target_sid ).
          IF iv_reason IS INITIAL.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_FORCE_REASON_REQUIRED' error_text = 'A forced transport operation requires a recorded reason.'.
          ENDIF.
          SELECT SINGLE * FROM ztd_route INTO route WHERE to_sid = target_sid AND to_cli = target_client AND enabled = 'X' AND force_ok = 'X'.
          IF sy-subrc <> 0.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_FORCE_NOT_CONFIGURED' error_text = 'Force is not enabled for this target/client in the SAP-side TD configuration.'.
          ENDIF.
        ENDIF.
        CASE iv_operation.
          WHEN 'CAPABILITIES'.
            check_profile( ).
            IF iv_target IS NOT INITIAL. status_rows = get_status_rows( target_sid ). ENDIF.
            reply-landscape = landscape( ).
            IF reply-landscape-routes IS INITIAL.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_SETUP_REQUIRED' error_text = 'Complete SAP-side TD route configuration before commissioning the worker.'.
            ENDIF.
            SELECT SINGLE release FROM cvers INTO reply-sap_basis WHERE component = 'SAP_BASIS'.
            APPEND 'LANDSCAPE' TO reply-operations. APPEND 'CATALOG' TO reply-operations.
            APPEND 'QUEUE' TO reply-operations. APPEND 'IMPORT' TO reply-operations.
            APPEND 'STATUS' TO reply-operations. APPEND 'LOG' TO reply-operations.
            APPEND 'DETAIL' TO reply-operations. APPEND 'RELEASE' TO reply-operations. APPEND 'ADD_QUEUE' TO reply-operations.
            reply-ready = 'X'.
          WHEN 'LANDSCAPE'.
            reply-landscape = landscape( ).
          WHEN 'CATALOG'.
            SELECT * FROM e070 INTO TABLE headers UP TO 1000 ROWS WHERE strkorr = space.
            LOOP AT headers INTO header.
              request = request_info( request_id = header-trkorr full = space ). APPEND request TO reply-requests.
            ENDLOOP.
            SELECT * FROM ztd_route INTO TABLE routes WHERE enabled = 'X'.
            LOOP AT routes INTO route.
              requests = queue( target_sid = route-to_sid target_client = route-to_cli ).
              LOOP AT requests INTO request.
                READ TABLE reply-requests TRANSPORTING NO FIELDS WITH KEY id = request-id.
                IF sy-subrc <> 0. APPEND request TO reply-requests. ENDIF.
              ENDLOOP.
            ENDLOOP.
          WHEN 'QUEUE'.
            reply-queue = queue( target_sid = target_sid target_client = target_client ).
          WHEN 'IMPORT'.
            SELECT SINGLE * FROM ztd_route INTO route WHERE to_sid = target_sid AND to_cli = target_client AND enabled = 'X'.
            IF sy-subrc <> 0.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_ROUTE_NOT_ALLOWED' error_text = 'The target/client is not enabled in the SAP-side TD configuration.'.
            ENDIF.
            IF route-force_only = 'X' AND iv_force <> 'X'.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_FORCE_CONFIRMATION_REQUIRED' error_text = 'This SAP-side route requires an explicitly forced operation.'.
            ENDIF.
            operation = start_import( request_id = iv_request target_sid = target_sid target_client = target_client
              operation_id = iv_operation_id actor = iv_actor reason = iv_reason force = iv_force ).
            reply-job = operation-job.
          WHEN 'STATUS' OR 'LOG'.
            operation = load_operation( iv_operation_id ).
            IF operation-target_sid <> target_sid OR operation-target_client <> target_client.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'OPERATION_CONFLICT' error_text = 'The operation belongs to a different target/client.'.
            ENDIF.
            refresh_operation( CHANGING value = operation ). reply-job = operation-job.
            IF iv_operation = 'LOG'.
              reply-log-path = 'SAP TMS stdout and persisted operation ledger'.
              reply-log-text = operation-stdout.
              IF reply-log-text IS INITIAL. reply-log-text = zcl_td_json=>serialize( operation-job-steps ). ENDIF.
              CALL FUNCTION 'TR_READ_GLOBAL_INFO_OF_REQUEST' EXPORTING iv_trkorr = operation-transport_id
                IMPORTING es_cofile = cofile EXCEPTIONS OTHERS = 1.
              IF sy-subrc = 0.
                cofile_json = zcl_td_json=>serialize( cofile ).
                CONCATENATE reply-log-text cl_abap_char_utilities=>newline 'SAP cofile information:' cl_abap_char_utilities=>newline cofile_json INTO reply-log-text.
              ENDIF.

            ENDIF.
          WHEN 'DETAIL'.
            reply-request = request_info( iv_request ).
          WHEN 'RELEASE'.
            require_auth( activity = '43' system_id = target_sid ).
            request = request_info( iv_request ).
            IF request-source_sid <> sy-sysid.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_RELEASE_WRONG_SYSTEM' error_text = 'Release must run in the request source system.'.
            ENDIF.
            release_request = iv_request.
            CALL FUNCTION 'TRINT_RELEASE_REQUEST' EXPORTING iv_trkorr = release_request iv_dialog = space EXCEPTIONS OTHERS = 1.
            IF sy-subrc <> 0.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_RELEASE_FAILED' error_text = 'SAP rejected release. Check task release state, transport authorizations, object checks and export logs.'.
            ENDIF.
            reply-request = request_info( iv_request ).
          WHEN 'ADD_QUEUE'.
            require_auth( activity = '16' system_id = target_sid ).
            SELECT SINGLE * FROM ztd_route INTO route WHERE to_sid = target_sid AND to_cli = target_client AND enabled = 'X'.
            IF sy-subrc <> 0.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_ROUTE_NOT_ALLOWED' error_text = 'The target/client is not enabled in the SAP-side TD configuration.'.
            ENDIF.
            command = 'ADDTOBUFFER'. force = iv_force.
            parameter-name = 'IV_COMMAND'. parameter-kind = abap_func_exporting. GET REFERENCE OF command INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'IV_SYSTEM'. GET REFERENCE OF target_sid INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'IV_REQUEST'. GET REFERENCE OF iv_request INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'IV_TARCLI'. GET REFERENCE OF target_client INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'IV_MONITOR'. GET REFERENCE OF blank INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'IV_VERBOSE'. INSERT parameter INTO TABLE parameter_table.
            parameter-name = 'EV_TP_RET_CODE'. parameter-kind = abap_func_importing. GET REFERENCE OF return_code INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            IF iv_force = 'X'.
              SELECT SINGLE * FROM fupararef INTO meta WHERE funcname = 'TMS_MGR_MAINTAIN_TR_QUEUE' AND parameter = 'IV_FORCE'.
              IF sy-subrc <> 0.
                RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_FORCE_UNSUPPORTED' error_text = 'The queue manager on this SAP release has no supported force parameter.'.
              ENDIF.
              parameter-name = 'IV_FORCE'. parameter-kind = abap_func_exporting. GET REFERENCE OF force INTO parameter-value. INSERT parameter INTO TABLE parameter_table.
            ENDIF.
            exception-name = 'OTHERS'. exception-value = 1. INSERT exception INTO TABLE exception_table.
            CALL FUNCTION 'TMS_MGR_MAINTAIN_TR_QUEUE' PARAMETER-TABLE parameter_table EXCEPTION-TABLE exception_table.
            IF sy-subrc <> 0 OR return_code >= 8.
              RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_ADD_QUEUE_FAILED' error_text = 'SAP rejected adding this request to the target buffer. Inspect its TMS logs.'.
            ENDIF.
            reply-added = 'X'.
          WHEN OTHERS.
            RAISE EXCEPTION TYPE zcx_td_error EXPORTING error_code = 'SAP_INVALID_OPERATION' error_text = 'Unsupported Transport Desk operation.'.
        ENDCASE.
        reply-ok = 'X'.
      CATCH zcx_td_error INTO data_error.
        reply-error_code = data_error->code. reply-error_text = data_error->detail.
      CATCH cx_root INTO system_error.
        reply-error_code = 'SAP_GATEWAY_FAILURE'.
        reply-error_text = 'The SAP gateway encountered an interface, data or runtime error. Inspect ST22/SM21 and the TD background job; do not redispatch an uncertain import.'.
    ENDTRY.
    json = zcl_td_json=>serialize( reply ).
  ENDMETHOD.
ENDCLASS.
