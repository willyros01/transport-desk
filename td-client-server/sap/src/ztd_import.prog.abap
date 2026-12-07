REPORT ztd_import.
PARAMETERS p_op TYPE c LENGTH 36 OBLIGATORY LOWER CASE.
DATA failure TYPE REF TO zcx_td_error.
DATA operation_id TYPE string.
START-OF-SELECTION.
  TRY.
      operation_id = p_op.
      zcl_td_gateway=>run_import( operation_id ).
    CATCH zcx_td_error INTO failure.
      WRITE: / failure->code, / failure->detail.
      MESSAGE 'TD dispatch failed; retain the operation ID and inspect its SAP status.' TYPE 'E'.
  ENDTRY.
